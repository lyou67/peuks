/**
 * Le formulaire de réservation, avec le vrai agenda. Chaque écran demandé par WhatsApp arrive ici :
 * on retrouve le client par son jeton, on enregistre son choix, on renvoie l'écran suivant.
 *
 * - Créneaux, durées, suppléments, report, liste d'attente, retard : les mêmes fonctions que les boutons.
 * - Rien n'est écrit avant l'action finale (« Confirmer », « Oui, j'annule »…). Elle prend le jeton et
 *   écrit dans la même transaction : un double appui, ou deux clients sur la même heure, un seul passe.
 * - Le message de fin (« C'est calé ✅ ») part par la file de tâches (src/flows/after.ts).
 */
import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import {
  cancelAppointment,
  createAppointment,
  listUpcomingAppointments,
  rescheduleAppointment,
  type UpcomingAppointment,
} from '../agenda/appointments.js';
import { findAgendaDays, isSlotAvailable, type Query } from '../agenda/availability.js';
import { listSupplements, pickSupplements } from '../agenda/settings.js';
import { countPlaces, suggestSlots, type DaySlot } from '../agenda/slots.js';
import {
  candidatesFor,
  findTeamSlots,
  loadServices,
  loadTeam,
  mergeServices,
  numberBarber,
  serviceForClient,
  type Candidate,
  type TeamBarber,
} from '../agenda/team.js';
import { parisDate } from '../agenda/time.js';
import type { Clock } from '../clock.js';
import type { Db } from '../db/client.js';
import { appointments, salonLogos, services, type FlowResult } from '../db/schema.js';
import { findLateCandidate, reportClientLate } from '../delays/client-late.js';
import { enqueue } from '../jobs/queue.js';
import { fr } from '../messages/fr.js';
import { findColleagueOptions, onSameNumber, referralStillOk } from '../referral/colleagues.js';
import { receivesReferral, sendsReferral } from '../referral/rules.js';
import { planAppointmentJobs } from '../reminders/jobs.js';
import { plageRange, type PlageKey, type Policy } from '../reminders/rules.js';
import { registerEntry } from '../waitlist/entries.js';
import { enqueueFreedSlot } from '../waitlist/offers.js';
import { FORM_DONE_JOB, type FormDone } from './after.js';
import { renderBanner } from './banner.js';
import { flowDone, str, type FlowRequest, type FlowScreen } from './endpoint.js';
import {
  accueilScreen,
  annulerScreen,
  ANY_BARBER,
  attenteScreen,
  chosenDay,
  chosenHours,
  FIRST_HOURS,
  horaireScreen,
  hourId,
  MORE_DAYS,
  recapScreen,
  reserverScreen,
  retardScreen,
  tappedHour,
  withError,
  type AccueilInput,
} from './form.js';
import { claimForm, EMPTY_FORM, findFormSession, saveFormState, type FormState } from './session.js';

const t = fr.formulaire;
const FIRST_DAYS = 7;
/** 20 boutons au plus dans une rangée de jours. */
const ALL_DAYS = 19;
/** « Dès mardi 14h » : on ne cherche pas plus loin. */
const NEXT_DAYS = 14;
const BANNER_TTL_MS = 10 * 60_000;
const PLAGES: Record<string, PlageKey> = { matin: 'm', apres_midi: 'a', soir: 's' };
/** Les actions qui terminent le formulaire : les rejouer n'est pas une erreur. */
const FINAL_STEPS = new Set(['confirmer', 'annuler', 'retard', 'attente']);

/** Annule la transaction en cours : la place est prise, ou le jeton a déjà servi. */
class Undo extends Error {
  constructor(readonly reason: 'pris' | 'introuvable' | 'deja_fini') {
    super(reason);
  }
}

export interface BookingFormDeps {
  db: Db;
  clock: Clock;
  policy: Policy;
  /** Un message de fin attend dans la file. */
  wake(): void;
}

type Found = NonNullable<Awaited<ReturnType<typeof findFormSession>>>;

interface Choice {
  serviceId: string;
  serviceName: string;
  names: string[];
  minutes: number;
  /** Ce que voit le client : jamais sa durée à lui. */
  publicMinutes: number;
  cents: number;
  supplements: { names: string | null; minutes: number; cents: number };
}

interface Day {
  date: string;
  slots: DaySlot[];
  /** RDV qui tiennent encore. */
  places: number;
}

export function createBookingForm(deps: BookingFormDeps): { answer(request: FlowRequest): Promise<FlowScreen | null> } {
  const banners = new Map<string, { at: number; png: string }>();

  async function banner(salon: { id: string; name: string }): Promise<string> {
    const at = deps.clock().getTime();
    const known = banners.get(salon.id);
    if (known && at - known.at < BANNER_TTL_MS) return known.png;
    const [logo] = await deps.db.select().from(salonLogos).where(eq(salonLogos.salonId, salon.id));
    const png = renderBanner({ salon: salon.name, ...(logo ? { logo: { data: Buffer.from(logo.data, 'base64'), type: logo.type } } : {}) });
    banners.set(salon.id, { at, png });
    return png;
  }

  return {
    async answer(request) {
      const now = deps.clock();
      const found = await findFormSession(deps.db, request.token);
      if (!found || !found.number.active || found.client.excluded || found.session.expiresAt <= now) return null;
      if (found.session.finishedAt) {
        const again = request.action === 'data_exchange' && FINAL_STEPS.has(str(request.data.etape));
        return again ? flowDone(request.token) : null;
      }
      const numberBarberId = numberBarber({ ...found.number, barberActive: found.barberActive, barberStatus: found.barberStatus });
      if (numberBarberId === 'ferme') return null;
      const team = await loadTeam(deps.db, found.salon.id);
      return new Form(deps, found, team, numberBarberId, now, banner).answer(request);
    },
  };
}

class Form {
  private readonly s: FormState;
  private readonly db: Db;
  private movingRdv: UpcomingAppointment | null | undefined;

  constructor(
    private readonly deps: BookingFormDeps,
    private readonly found: Found,
    private readonly team: TeamBarber[],
    private readonly numberBarberId: string | null,
    private readonly now: Date,
    private readonly loadBanner: (salon: { id: string; name: string }) => Promise<string>,
  ) {
    this.db = deps.db;
    this.s = { ...EMPTY_FORM, ...(found.session.state as Partial<FormState>) };
  }

  async answer({ action, token, data }: FlowRequest): Promise<FlowScreen | null> {
    const opening = action !== 'data_exchange' && action !== 'BACK';
    let screen: FlowScreen | null;
    if (action === 'BACK') screen = await this.horaire();
    else if (opening) screen = await this.open();
    else screen = await this.step(token, data);
    await saveFormState(this.db, this.found.session.id, this.s, opening ? this.now : undefined);
    return screen;
  }

  private open(): Promise<FlowScreen | null> {
    switch (this.s.open) {
      case 'ACCUEIL':
        return this.accueil();
      case 'RESERVER':
        return this.reserver();
      case 'HORAIRE':
        return this.horaire();
      case 'ANNULER':
        return this.annulerPage();
      case 'RETARD':
        return this.retardPage();
    }
  }

  private async step(token: string, data: Record<string, unknown>): Promise<FlowScreen | null> {
    const s = this.s;
    switch (str(data.etape)) {
      case 'accueil':
        return this.chooseHome(str(data.choix));
      case 'barber':
      case 'prestation': {
        const barber = str(data.barber);
        if (barber && this.canChooseBarber) this.setBarber(barber);
        s.serviceId = str(data.prestation) || s.serviceId;
        s.supplementIds = Array.isArray(data.supplements) ? data.supplements.map(str).filter(Boolean) : [];
        Object.assign(s, { hour: '', pick: null, allHours: false, skipped: false });
        return data.etape === 'barber' ? this.reserver() : this.horaire();
      }
      case 'jour': {
        const day = chosenDay(data.jour, s.day);
        if (day === MORE_DAYS) {
          s.allDays = true;
          return this.horaire();
        }
        const agenda = await this.agenda();
        const chosen = agenda?.find((d) => d.date === day);
        if (chosen && chosen.slots.length === 0) {
          s.waitDay = day;
          return this.attente();
        }
        if (day !== s.day) Object.assign(s, { day, hour: '', pick: null, allHours: false });
        return this.horaire();
      }
      case 'toutes':
        s.allHours = true;
        return this.horaire();
      case 'choix':
        s.hour = tappedHour(data.heures, s.hour);
        return this.horaire();
      case 'heure': {
        const hours = chosenHours(data);
        if (hours.length !== 1) return this.horaire(hours.length === 0 ? t.choisisUneHeure : t.uneSeuleHeure);
        s.hour = hours[0]!;
        return this.recap();
      }
      case 'collegue':
        return this.chooseColleague(str(data.barber));
      case 'confirmer':
        return this.confirm(token);
      case 'attente':
        return this.wait(token, str(data.plage), data.tous === true);
      case 'annuler':
        return this.cancel(token);
      case 'retard':
        return this.late(token, str(data.minutes));
      default:
        return this.open();
    }
  }

  // -------------------------------------------------------------------------
  // Qui, quoi, combien de temps
  // -------------------------------------------------------------------------

  /** Les barbers qu'on peut réserver sur ce numéro : un loueur a le sien (CLAUDE.md §5). */
  private get chairs(): TeamBarber[] {
    return this.numberBarberId ? this.team.filter((b) => b.id === this.numberBarberId) : this.team.filter((b) => b.status !== 'loueur');
  }

  private get barber(): TeamBarber | null {
    const id = this.s.pick?.barberId ?? this.s.barberId ?? this.numberBarberId;
    return this.team.find((b) => b.id === id) ?? null;
  }

  private get canChooseBarber(): boolean {
    return this.numberBarberId === null && this.s.intent === 'reserver' && this.s.originId === null;
  }

  private setBarber(id: string): void {
    const any = id === ANY_BARBER;
    if (!any && !this.chairs.some((b) => b.id === id)) return;
    Object.assign(this.s, { any, barberId: any ? null : id });
  }

  private upcoming(): Promise<UpcomingAppointment[]> {
    return listUpcomingAppointments(this.db, { clientId: this.found.client.id, now: this.now });
  }

  /** Le RDV à déplacer ou à annuler. `null` : il n'existe plus. */
  private async target(): Promise<UpcomingAppointment | null> {
    if (this.movingRdv === undefined) this.movingRdv = (await this.upcoming()).find((a) => a.id === this.s.appointmentId) ?? null;
    return this.movingRdv;
  }

  private async choice(): Promise<Choice | null> {
    const { s, db } = this;
    const moving = s.intent === 'modifier' ? await this.target() : null;
    const barber = this.barber;
    const owners = s.any && !s.pick ? this.chairs.map((b) => b.id) : barber ? [barber.id] : [];
    const service = await serviceForClient(db, { serviceId: s.pick?.serviceId ?? s.serviceId, barberIds: owners, clientId: this.found.client.id, moving });
    if (!service) return null;
    const none = { names: null, minutes: 0, cents: 0 };
    const uuids = s.supplementIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
    const supplements = moving || s.any || !barber ? none : ((await pickSupplements(db, barber.id, uuids)) ?? none);
    const kept = moving?.serviceId === service.id ? moving.supplementNames : null;
    return {
      serviceId: service.id,
      serviceName: service.name,
      names: [service.name, ...[kept ?? supplements.names].filter((n) => n !== null)],
      minutes: service.durationMinutes + supplements.minutes,
      publicMinutes: service.publicMinutes + supplements.minutes,
      cents: service.priceCents + supplements.cents,
      supplements,
    };
  }

  private query(barber: TeamBarber, minutes: number): Query {
    return { barber, durationMinutes: minutes, now: this.now, ignoreAppointmentId: this.s.intent === 'modifier' ? this.s.appointmentId : null };
  }

  private candidates(choice: Choice): Promise<Candidate[]> {
    return candidatesFor(this.db, this.chairs, choice.serviceName, this.found.client.id);
  }

  /** Les jours ouverts et complets. « Peu importe » : ceux de tous, réunis. */
  private async agenda(choice?: Choice | null): Promise<Day[] | null> {
    const c = choice ?? (await this.choice());
    if (!c) return null;
    const barber = this.barber;
    const queries =
      this.s.any && !this.s.pick
        ? (await this.candidates(c)).map((x) => this.query(x.barber, x.service.durationMinutes))
        : barber
          ? [this.query(barber, c.minutes)]
          : [];
    const days = new Map<string, Day>();
    for (const [i, list] of (await findAgendaDays(this.db, queries)).entries()) {
      for (const { date, slots } of list) {
        const day = days.get(date) ?? { date, slots: [], places: 0 };
        day.places += countPlaces(slots.map((x) => x.start), queries[i]!.durationMinutes);
        for (const slot of slots) {
          const same = day.slots.find((x) => x.start.getTime() === slot.start.getTime());
          if (!same) day.slots.push({ ...slot });
          else if (slot.touching) same.touching = true;
        }
        days.set(date, day);
      }
    }
    const all = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
    for (const d of all) d.slots.sort((a, b) => a.start.getTime() - b.start.getTime());
    // La liste d'attente n'a de sens que pour un nouveau RDV.
    return this.s.intent === 'modifier' ? all.filter((d) => d.slots.length > 0) : all;
  }

  // -------------------------------------------------------------------------
  // Écrans
  // -------------------------------------------------------------------------

  private async head() {
    return { salon: this.found.salon.name, banner: await this.loadBanner(this.found.salon) };
  }

  /** « Comme d'habitude ? » pour un habitué ; ses RDV d'abord s'il en a. Sinon, directement la réservation. */
  private async accueil(): Promise<FlowScreen | null> {
    const [upcoming, usual, late] = [
      await this.upcoming(),
      await this.usual(),
      await findLateCandidate(this.db, { clientId: this.found.client.id, now: this.now }),
    ];
    if (upcoming.length === 0 && !usual) return this.reserver();
    const choices: AccueilInput['choices'] = [];
    const label = (a: UpcomingAppointment) => t.rdv(a.startsAt, a.serviceName, a.barberName);
    if (late && !late.reported) choices.push({ id: 'retard', title: t.enRetard, description: fr.retardClient.combien(late.startsAt) });
    for (const a of upcoming.slice(0, 5)) {
      choices.push({ id: `deplacer:${a.id}`, title: t.deplacer, description: label(a) }, { id: `annuler:${a.id}`, title: t.annuler, description: label(a) });
    }
    if (usual) choices.push({ id: 'habitude', title: upcoming.length > 0 ? t.commeDHabitudeRdv : t.oui, description: usual.label });
    choices.push(
      upcoming.length > 0
        ? { id: 'reserver', title: t.prendreRdv, description: t.prendreRdvDetail }
        : { id: 'reserver', title: t.autreChose, description: t.autreChoseDetail },
    );
    return accueilScreen({ ...(await this.head()), question: upcoming.length > 0 ? t.tuVeuxQuoi : t.commeDHabitude, choices });
  }

  /** Son dernier RDV, si ce barber et cette prestation se réservent encore ici. */
  private async usual(): Promise<{ state: Partial<FormState>; label: string } | null> {
    const chairs = this.chairs.map((b) => b.id);
    if (chairs.length === 0) return null;
    const [last] = await this.db
      .select({ barberId: appointments.barberId, serviceId: services.id, name: services.name, cents: services.priceCents, extras: appointments.supplementNames })
      .from(appointments)
      .innerJoin(services, and(eq(services.id, appointments.serviceId), eq(services.barberId, appointments.barberId), eq(services.active, true)))
      .where(and(eq(appointments.clientId, this.found.client.id), ne(appointments.status, 'annule'), inArray(appointments.barberId, chairs)))
      .orderBy(desc(appointments.createdAt))
      .limit(1);
    if (!last) return null;
    // Un RDV garde le nom de ses suppléments : on les reprend s'ils existent toujours tous.
    const wanted = last.extras?.split(' + ') ?? [];
    const known = wanted.length > 0 ? (await listSupplements(this.db, last.barberId)).filter((x) => x.active && wanted.includes(x.name)) : [];
    const extras = known.length === wanted.length ? known : [];
    const barber = this.team.find((b) => b.id === last.barberId)!;
    return {
      state: { barberId: last.barberId, serviceId: last.serviceId, supplementIds: extras.map((x) => x.id) },
      label: t.habitude([last.name, ...extras.map((x) => x.name)], barber.firstName, last.cents + extras.reduce((sum, x) => sum + x.priceCents, 0)),
    };
  }

  private async chooseHome(choice: string): Promise<FlowScreen | null> {
    const [what, appointmentId = null] = choice.split(':');
    const start = (state: Partial<FormState>) => {
      Object.assign(this.s, EMPTY_FORM, { open: this.s.open }, state);
      this.movingRdv = undefined;
    };
    switch (what) {
      case 'habitude': {
        const usual = await this.usual();
        start({ ...usual?.state, skipped: usual !== null });
        return usual ? this.horaire() : this.reserver();
      }
      case 'deplacer':
        start({ intent: 'modifier', appointmentId });
        return this.horaire();
      case 'annuler':
        start({ intent: 'annuler', appointmentId });
        return this.annulerPage();
      case 'retard':
        start({ intent: 'retard' });
        return this.retardPage();
      default:
        start({ ...(await this.usual())?.state });
        return this.reserver();
    }
  }

  private async reserver(error?: string): Promise<FlowScreen | null> {
    const { s } = this;
    const moving = s.intent === 'modifier' ? await this.target() : null;
    if (s.intent === 'modifier') {
      if (!moving) return null;
      s.barberId = moving.barberId;
    }
    const all = await loadServices(this.db, this.team.map((b) => b.id));
    const of = (id: string) => all.filter((x) => x.barberId === id);
    const chairs = (this.canChooseBarber ? this.chairs : this.barber ? [this.barber] : []).filter((b) => of(b.id).length > 0);
    if (chairs.length === 0) return null;

    // « Dès mardi 14h » sous chaque barber.
    let barbers: { id: string; name: string; next: Date | null }[] = [];
    if (chairs.length > 1) {
      const wanted = all.find((x) => x.id === s.serviceId)?.name.trim().toLowerCase();
      const minutes = (id: string) => (of(id).find((x) => x.name.trim().toLowerCase() === wanted) ?? of(id)[0]!).durationMinutes;
      const agendas = await findAgendaDays(this.db, chairs.map((b) => this.query(b, minutes(b.id))), NEXT_DAYS);
      barbers = chairs.map((b, i) => ({ id: b.id, name: b.firstName, next: agendas[i]!.find((d) => d.slots.length > 0)?.slots[0]?.start ?? null }));
      const soonest = [...barbers].filter((b) => b.next).sort((a, b) => a.next!.getTime() - b.next!.getTime())[0];
      if (!s.any && !chairs.some((b) => b.id === s.barberId)) s.barberId = (soonest ?? barbers[0]!).id;
      barbers.push({ id: ANY_BARBER, name: t.peuImporte, next: soonest?.next ?? null });
    } else {
      Object.assign(s, { any: false, barberId: chairs[0]!.id });
    }

    const offered = s.any ? mergeServices(chairs.flatMap((b) => of(b.id))) : of(s.barberId!);
    const name = all.find((x) => x.id === s.serviceId)?.name.trim().toLowerCase();
    // Il change de barber : on garde la même prestation si l'autre la fait.
    const service = offered.find((x) => x.id === s.serviceId) ?? offered.find((x) => x.name.trim().toLowerCase() === name) ?? offered[0]!;
    s.serviceId = service.id;
    const supplements = s.any || moving ? [] : (await listSupplements(this.db, s.barberId!)).filter((x) => x.active);
    return withError(
      reserverScreen({
        ...(await this.head()),
        today: parisDate(this.now),
        barbers,
        barberId: s.any ? ANY_BARBER : s.barberId!,
        services: offered.map((x) => ({ id: x.id, name: x.name, minutes: x.durationMinutes, cents: x.priceCents, fromPrice: 'fromPrice' in x ? x.fromPrice === true : false })),
        serviceId: service.id,
        supplements: supplements.map((x) => ({ id: x.id, name: x.name, minutes: x.durationMinutes, cents: x.priceCents })),
        supplementIds: s.supplementIds,
      }),
      error,
    );
  }

  private async horaire(error?: string): Promise<FlowScreen | null> {
    const { s } = this;
    s.pick = null;
    const moving = s.intent === 'modifier' ? await this.target() : null;
    if (s.intent === 'modifier') {
      // Annulé ou déjà passé entre-temps.
      if (!moving) return null;
      s.barberId = moving.barberId;
      s.serviceId ??= moving.serviceId;
    }
    const choice = await this.choice();
    if (!choice) return this.reserver();
    const agenda = (await this.agenda(choice))!;
    if (agenda.length === 0) return this.reserver(t.plusDePlace);

    const today = parisDate(this.now);
    const notes: string[] = [];
    if (moving) notes.push(t.auLieuDe(moving.startsAt));
    else if (this.barber && (s.originId || (s.skipped && this.numberBarberId === null))) notes.push(t.avec(this.barber.firstName));

    if (s.hour) s.day = parisDate(new Date(s.hour));
    const isFree = (date: string) => agenda.some((d) => d.date === date && d.slots.length > 0);
    if (!isFree(s.day)) {
      if (agenda.some((d) => d.date === s.day) && !error) notes.push(t.jourDemandeComplet(t.jour(s.day, today)));
      s.day = agenda.find((d) => d.slots.length > 0)?.date ?? '';
      s.hour = '';
    }
    if (!s.day) notes.push(t.toutComplet);
    // Un jour demandé plus loin que les premiers : on montre tout.
    if (agenda.findIndex((d) => d.date === s.day) >= FIRST_DAYS) s.allDays = true;
    const shown = agenda.slice(0, s.allDays ? ALL_DAYS : FIRST_DAYS);

    const day = agenda.find((d) => d.date === s.day);
    const slots = day?.slots ?? [];
    const starts = slots.map((x) => x.start);
    // Son heure n'est pas dans la première sélection : on les montre toutes.
    let hours = s.allHours ? starts : suggestSlots(slots, FIRST_HOURS);
    if (s.hour && !hours.some((h) => hourId(h) === s.hour)) hours = starts;
    if (!hours.some((h) => hourId(h) === s.hour)) s.hour = '';
    return horaireScreen({
      today,
      days: shown.map((d) => ({ date: d.date, full: d.slots.length === 0 })),
      moreDays: shown.length < agenda.length && !s.allDays,
      day: s.day,
      hours,
      hour: s.hour,
      moreHours: hours.length < starts.length,
      places: day?.places ?? 0,
      note: notes.join('\n'),
      error,
    });
  }

  /** L'heure choisie est-elle libre ? « Peu importe » : on l'attribue à un barber. */
  private async checkHour(): Promise<{ start: Date; choice: Choice; barber: TeamBarber } | null> {
    const { s } = this;
    const start = new Date(s.hour);
    if (Number.isNaN(start.getTime())) return null;
    if (s.any && !s.pick) {
      const base = await this.choice();
      const slots = base ? await findTeamSlots(this.db, await this.candidates(base), parisDate(start), this.now) : [];
      const slot = slots.find((x) => x.start.getTime() === start.getTime());
      if (!slot) return null;
      s.pick = { barberId: slot.barber.id, serviceId: slot.service.id };
    }
    const [choice, barber] = [await this.choice(), this.barber];
    if (!choice || !barber || !(await isSlotAvailable(this.db, this.query(barber, choice.minutes), start))) return null;
    return { start, choice, barber };
  }

  private async taken(): Promise<FlowScreen | null> {
    Object.assign(this.s, { hour: '', pick: null });
    return this.horaire(t.vientDEtrePris);
  }

  private async recap(): Promise<FlowScreen | null> {
    const moving = this.s.intent === 'modifier' ? await this.target() : null;
    if (this.s.intent === 'modifier' && !moving) return null;
    const ok = await this.checkHour();
    if (!ok) return this.taken();
    const { barber, choice, start } = ok;
    return recapScreen({
      ...(await this.head()),
      start,
      barber: barber.firstName,
      services: choice.names,
      minutes: choice.publicMinutes,
      cents: choice.cents,
      oldStart: moving?.startsAt,
      // Un loueur encaisse lui-même.
      payment: barber.status === 'loueur' ? barber.profile.paymentMethods : this.found.salon.paymentMethods,
    });
  }

  private get origin(): TeamBarber | null {
    const { s } = this;
    if (s.any || s.originId || s.intent !== 'reserver') return null;
    return this.barber && sendsReferral(this.barber) ? this.barber : null;
  }

  private async attente(): Promise<FlowScreen | null> {
    const { s, origin } = this;
    const name = origin ? (await this.choice())?.serviceName : undefined;
    const options = origin && name ? await this.colleagues(origin, name) : [];
    return attenteScreen({
      barber: s.any ? null : (this.barber?.firstName ?? null),
      date: s.waitDay,
      colleagues: options.map((o) => ({ id: o.barber.id, name: o.barber.firstName })),
      canChooseAny: origin !== null && this.team.some((b) => b.id !== origin.id && receivesReferral(b)),
    });
  }

  private colleagues(origin: TeamBarber, serviceName: string) {
    return findColleagueOptions(this.db, { origin, team: this.team, serviceName, date: this.s.waitDay, now: this.now, clientId: this.found.client.id });
  }

  private async chooseColleague(barberId: string): Promise<FlowScreen | null> {
    const { s, origin } = this;
    const name = origin ? (await this.choice())?.serviceName : undefined;
    const option = origin && name ? (await this.colleagues(origin, name)).find((o) => o.barber.id === barberId) : undefined;
    if (!origin || !option) return this.taken();
    Object.assign(s, { originId: origin.id, barberId, serviceId: option.service.id, supplementIds: [], day: s.waitDay, hour: '', allHours: false });
    return this.horaire();
  }

  private async annulerPage(): Promise<FlowScreen | null> {
    const a = await this.target();
    return a ? annulerScreen(t.rdv(a.startsAt, a.serviceName, a.barberName)) : null;
  }

  private async retardPage(): Promise<FlowScreen | null> {
    const late = await findLateCandidate(this.db, { clientId: this.found.client.id, now: this.now });
    return late && !late.reported ? retardScreen(late.startsAt) : null;
  }

  // -------------------------------------------------------------------------
  // Actions finales
  // -------------------------------------------------------------------------

  /** Jeton, écriture et message de fin : tout ou rien. */
  private async finish(token: string, result: FlowResult, write: (tx: Db) => Promise<FormDone>): Promise<FlowScreen> {
    const sessionId = this.found.session.id;
    try {
      await this.db.transaction(async (tx) => {
        if (!(await claimForm(tx, sessionId, result, this.now))) throw new Undo('deja_fini');
        const done = await write(tx);
        await enqueue(tx, { type: FORM_DONE_JOB, runAt: this.now, payload: { sessionId, done }, dedupeKey: `${FORM_DONE_JOB}:${sessionId}` });
      });
    } catch (err) {
      // Double appui : le premier a tout fait, on ferme simplement le formulaire.
      if (err instanceof Undo && err.reason === 'deja_fini') return flowDone(token);
      throw err;
    }
    this.deps.wake();
    return flowDone(token);
  }

  private async confirm(token: string): Promise<FlowScreen | null> {
    const { s, now } = this;
    const clientId = this.found.client.id;
    const moving = s.intent === 'modifier' ? await this.target() : null;
    if (s.intent === 'modifier' && !moving) return null;
    const ok = await this.checkHour();
    const origin = this.team.find((b) => b.id === s.originId) ?? null;
    if (!ok || (origin && !(await referralStillOk(this.db, origin, ok.barber, parisDate(ok.start))))) return this.taken();
    const { start, choice, barber } = ok;

    // Le collègue a son propre numéro : rien n'est réservé tant que le client ne lui a pas écrit.
    if (origin && !onSameNumber(barber, { id: this.found.number.id, barberId: this.numberBarberId })) {
      return this.finish(token, 'collegue', async () => ({
        kind: 'collegue',
        barberId: barber.id,
        originBarberId: origin.id,
        serviceId: choice.serviceId,
        startsAt: start.toISOString(),
      }));
    }

    const slot = { serviceId: choice.serviceId, startsAt: start, durationMinutes: choice.minutes, priceCents: choice.cents };
    try {
      return await this.finish(token, moving ? 'deplace' : 'rdv', async (tx) => {
        const r = moving
          ? await rescheduleAppointment(tx, { ...slot, appointmentId: moving.id, clientId, now })
          : await createAppointment(tx, {
              ...slot,
              barberId: barber.id,
              clientId,
              supplements: choice.supplements,
              ...(origin ? { source: 'report_collegue' as const, referredFromBarberId: origin.id } : {}),
            });
        // La contrainte de la base a refusé : quelqu'un vient de prendre cette heure.
        if (!r.ok) throw new Undo(r.reason);
        await planAppointmentJobs(tx, { appointmentId: r.appointmentId, now });
        if (moving) {
          await enqueueFreedSlot(
            tx,
            { barberId: moving.barberId, startsAt: moving.startsAt, eventId: `${moving.id}:r${now.getTime()}`, excludeClientId: clientId },
            now,
          );
        }
        return { kind: moving ? 'deplace' : 'rdv', appointmentId: r.appointmentId };
      });
    } catch (err) {
      if (err instanceof Undo) return err.reason === 'pris' ? this.taken() : null;
      throw err;
    }
  }

  private async cancel(token: string): Promise<FlowScreen | null> {
    const a = await this.target();
    if (!a) return null;
    const clientId = this.found.client.id;
    try {
      return await this.finish(token, 'annule', async (tx) => {
        const r = await cancelAppointment(tx, { appointmentId: a.id, clientId, now: this.now, lateCancelHours: this.deps.policy.lateCancelHours });
        if (!r.ok) throw new Undo('introuvable');
        await enqueueFreedSlot(tx, { barberId: a.barberId, startsAt: a.startsAt, eventId: `${a.id}:c`, excludeClientId: clientId }, this.now);
        return { kind: 'annule', appointmentId: a.id, startsAt: a.startsAt.toISOString() };
      });
    } catch (err) {
      if (err instanceof Undo) return null;
      throw err;
    }
  }

  private async wait(token: string, plage: string, anyone: boolean): Promise<FlowScreen | null> {
    const { s } = this;
    const [key, choice] = [PLAGES[plage], await this.choice()];
    if (!key || !choice || !s.waitDay) return this.horaire();
    const any = s.any || (anyone && this.origin !== null);
    const { from, to } = plageRange(s.waitDay, key);
    try {
      return await this.finish(token, 'attente', async (tx) => {
        const entry = await registerEntry(tx, {
          clientId: this.found.client.id,
          salonId: this.found.salon.id,
          barberId: any ? null : this.barber!.id,
          serviceId: choice.serviceId,
          from,
          to,
          now: this.now,
        });
        if (!entry) throw new Undo('pris');
        return { kind: 'attente', date: s.waitDay, plage: key, barberName: any ? null : this.barber!.firstName, created: entry.created };
      });
    } catch (err) {
      if (err instanceof Undo) return withError(await this.attente() as FlowScreen, fr.attenteImpossible);
      throw err;
    }
  }

  private async late(token: string, minutes: string): Promise<FlowScreen | null> {
    const clientId = this.found.client.id;
    const a = await findLateCandidate(this.db, { clientId, now: this.now });
    if (!a || a.reported) return null;
    try {
      return await this.finish(token, 'retard', async (tx) => {
        const arg = `${a.id}:${a.startsAt.getTime()}:${minutes}`;
        const r = await reportClientLate(tx, { arg, clientId, now: this.now, policy: this.deps.policy });
        if (r === 'invalide') throw new Undo('introuvable');
        return { kind: 'retard', appointmentId: a.id, already: r === 'deja' };
      });
    } catch (err) {
      if (err instanceof Undo) return null;
      throw err;
    }
  }
}

