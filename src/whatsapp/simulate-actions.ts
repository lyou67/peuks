/**
 * Les commandes de `npm run simulate` pour l'étape 4C (retards, imprévu). Elles agissent sur la
 * base ; c'est le serveur local qui envoie ensuite les messages (worker), en simulation.
 * Chaque fonction renvoie le texte à afficher dans le terminal. Testées avec la vraie app.
 */
import { and, asc, eq, gt, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import { UPCOMING_STATUSES } from '../agenda/appointments.js';
import { loadDayDelay, pressDelay, type DelayKind } from '../agenda/delays.js';
import { findDaySlots } from '../agenda/availability.js';
import { loadServices } from '../agenda/team.js';
import { addDays, isoWeekday, parisDate, parisDateTime, timeToMinutes } from '../agenda/time.js';
import type { Db } from '../db/client.js';
import { DEMO_BLOCK_REASON, installDemoAgenda } from '../db/demo-agenda.js';
import { appointments, barbers, clients, jobs, salons, timeBlocks, whatsappNumbers, workingHours } from '../db/schema.js';
import { DELAY_ALERT_JOB } from '../agenda/delays.js';
import { CHECKIN_JOB, checkinDecision } from '../delays/checkin.js';
import { TIMEOUT_JOB } from '../delays/client-late.js';
import { applyImprevu, listAffected } from '../imprevu/imprevu.js';
import { enqueue } from '../jobs/queue.js';
import { heure, jourCourt } from '../messages/fr.js';
import { DEFAULT_POLICY } from '../reminders/rules.js';
import { buildSummaryMessages, SUMMARY_JOB } from '../summary/job.js';
import { currentSunday, periodEndingOn } from '../summary/period.js';
import { freeContent } from './templates.js';

/** Le barber du numéro WhatsApp Peuks visé (numéro de salon : son premier salarié). */
async function barberOf(db: Db, phoneNumberId: string) {
  const [row] = await db
    .select({ barber: barbers })
    .from(whatsappNumbers)
    .innerJoin(barbers, or(eq(barbers.id, whatsappNumbers.barberId), eq(barbers.salonId, whatsappNumbers.salonId)))
    .where(eq(whatsappNumbers.phoneNumberId, phoneNumberId))
    .orderBy(asc(barbers.createdAt))
    .limit(1);
  if (!row) throw new Error(`Aucun barber sur le numéro ${phoneNumberId}.`);
  return row.barber;
}

// ---------------------------------------------------------------------------
// Report vers un collègue : de quoi jouer le parcours en local
// ---------------------------------------------------------------------------

/** Prénom du collègue de démo : différent des vrais barbers, « collegue retirer » le désactive. */
const DEMO_COLLEAGUE = 'Rayan';

/** Numéro inventé du collègue : rien ne part vers lui, tout reste en simulation. */
const DEMO_NUMBER = { phoneNumberId: 'SIMU-COLLEGUE', displayPhoneNumber: '+33 7 00 00 00 99' };

/**
 * `collegue` : ajoute Rayan (salarié, mêmes horaires et prestations) au salon et active le report.
 * `collegue numero` : Rayan a en plus son propre numéro, pour jouer le parcours « lien wa.me ».
 */
export async function simulateColleague(db: Db, opts: { phoneNumberId: string; ownNumber: boolean; now: Date }): Promise<string> {
  const origin = await barberOf(db, opts.phoneNumberId);
  const today = parisDate(opts.now);
  let [rayan] = await db.select().from(barbers).where(and(eq(barbers.salonId, origin.salonId), eq(barbers.firstName, DEMO_COLLEAGUE)));
  if (rayan && !rayan.active) await db.update(barbers).set({ active: true }).where(eq(barbers.id, rayan.id));
  if (!rayan) {
    [rayan] = await db.insert(barbers).values({ salonId: origin.salonId, firstName: DEMO_COLLEAGUE, status: 'salarie' }).returning();
    const [salon] = await db.select().from(salons).where(eq(salons.id, origin.salonId));
    await installDemoAgenda(db, { barberId: rayan!.id, salonId: origin.salonId, today, address: salon!.address ?? '12 rue Oberkampf, 75011 Paris' });
  }
  // Le congé et le blocage de l'agenda de démo tomberaient parfois sur le jour à tester.
  await db.delete(timeBlocks).where(and(eq(timeBlocks.barberId, rayan!.id), eq(timeBlocks.reason, DEMO_BLOCK_REASON)));
  await db.update(salons).set({ colleagueReferralEnabled: true }).where(eq(salons.id, origin.salonId));
  if (opts.ownNumber) {
    await db
      .insert(whatsappNumbers)
      .values({ ...DEMO_NUMBER, barberId: rayan!.id, kind: 'test' })
      .onConflictDoUpdate({ target: whatsappNumbers.phoneNumberId, set: { barberId: rayan!.id, active: true } });
  } else {
    await db.update(whatsappNumbers).set({ active: false }).where(eq(whatsappNumbers.phoneNumberId, DEMO_NUMBER.phoneNumberId));
  }
  return [
    `Rayan est dans le salon, report activé. ${opts.ownNumber ? `Son numéro : ${DEMO_NUMBER.displayPhoneNumber} (lien wa.me).` : 'Pas de numéro à lui : tout se passe dans la même conversation.'}`,
    'Ensuite : npm run simulate -- complet   puis   npm run simulate -- texte "Salut"',
  ].join('\n');
}

/** `collegue retirer` : Rayan s'en va, le report est coupé et les faux RDV à venir sont effacés. */
export async function removeSimulatedColleague(db: Db, opts: { phoneNumberId: string; now: Date }): Promise<string> {
  const origin = await barberOf(db, opts.phoneNumberId);
  await db.update(barbers).set({ active: false }).where(and(eq(barbers.salonId, origin.salonId), eq(barbers.firstName, DEMO_COLLEAGUE)));
  await db.update(whatsappNumbers).set({ active: false }).where(eq(whatsappNumbers.phoneNumberId, DEMO_NUMBER.phoneNumberId));
  await db.update(salons).set({ colleagueReferralEnabled: false }).where(eq(salons.id, origin.salonId));
  const gone = await db
    .delete(appointments)
    .where(and(eq(appointments.barberId, origin.id), eq(appointments.source, 'barber'), isNull(appointments.clientId), gt(appointments.startsAt, opts.now)))
    .returning({ id: appointments.id });
  return `Rayan retiré, report coupé, ${gone.length} faux RDV effacé(s).`;
}

/** `complet` : remplit le prochain jour de travail de ce barber (RDV « saisis par le barber »). */
export async function simulateFullDay(db: Db, opts: { phoneNumberId: string; now: Date }): Promise<string> {
  const barber = await barberOf(db, opts.phoneNumberId);
  const hours = await db.select().from(workingHours).where(eq(workingHours.barberId, barber.id));
  // Complet pour TOUTES ses prestations : on remplit à la durée de la plus courte.
  const offered = await loadServices(db, [barber.id]);
  const shortest = Math.min(barber.slotStepMinutes, ...offered.map((s) => s.durationMinutes));
  for (let i = 1; i <= 14; i++) {
    const date = addDays(parisDate(opts.now), i);
    const ranges = hours.filter((h) => h.weekday === isoWeekday(date));
    if (ranges.length === 0) continue;
    const query = { barber, durationMinutes: shortest, now: opts.now };
    let free = await findDaySlots(db, query, date);
    if (free.length === 0) continue;
    let added = 0;
    // Deux passes au besoin : un faux RDV qui en chevaucherait un autre est ignoré.
    while (free.length > 0) {
      for (const start of free) added += await createAppointmentAsBarber(db, barber.id, start, shortest);
      free = await findDaySlots(db, query, date);
    }
    return `${barber.firstName} est complet le ${jourCourt(date)} (${added} faux RDV, sans client).`;
  }
  throw new Error(`Aucun jour à remplir pour ${barber.firstName}.`);
}

/** Un faux RDV sans client, seulement pour occuper la place. Un chevauchement est ignoré. */
async function createAppointmentAsBarber(db: Db, barberId: string, start: Date, minutes: number): Promise<number> {
  const rows = await db
    .insert(appointments)
    .values({ barberId, startsAt: start, endsAt: new Date(start.getTime() + minutes * 60_000), status: 'confirme', source: 'barber' })
    .onConflictDoNothing()
    .returning({ id: appointments.id });
  return rows.length;
}

/** `lien` : le numéro Meta visé par le dernier lien wa.me reçu. */
export async function numberByDisplay(db: Db, digits: string): Promise<string> {
  const rows = await db.select().from(whatsappNumbers).where(eq(whatsappNumbers.active, true));
  const found = rows.find((n) => n.displayPhoneNumber.replace(/\D/g, '') === digits);
  if (!found) throw new Error(`Aucun numéro actif ne correspond à ${digits}.`);
  return found.phoneNumberId;
}

const KINDS: Record<string, DelayKind> = { '+10': 'plus_10', '+20': 'plus_20', '-10': 'moins_10', heure: 'a_l_heure' };

/** `retard +10|+20|-10|heure` : comme un clic sur l'écran du barber. */
export async function simulateDelay(db: Db, opts: { phoneNumberId: string; arg: string; now: Date }): Promise<string> {
  const kind = KINDS[opts.arg];
  if (!kind) throw new Error('Usage : npm run simulate -- retard +10 | +20 | -10 | heure');
  const b = await barberOf(db, opts.phoneNumberId);
  await pressDelay(db, { barberId: b.id, kind, now: opts.now });
  const delay = await loadDayDelay(db, b.id, parisDate(opts.now), opts.now);
  const lines = delay.shifts.map((s) => `  ${s.shiftMinutes > 0 ? `+${s.shiftMinutes} min` : "à l'heure"} → passage à ${heure(s.newStartsAt)}${s.needsNotice ? '  (sera prévenu)' : ''}`);
  return [
    `${b.firstName} : ${delay.currentMinutes > 0 ? `${delay.currentMinutes} min de retard` : "à l'heure"}.`,
    ...lines,
    'Les clients seront prévenus après le délai de regroupement. Pour ne pas attendre : npm run simulate -- alertes',
  ].join('\n');
}

/** `alertes` : fin du délai de regroupement, les alertes de retard partent maintenant. */
export async function simulateAlertsNow(db: Db, opts: { now: Date }): Promise<string> {
  const rows = await db
    .update(jobs)
    .set({ runAt: opts.now })
    .where(and(eq(jobs.type, DELAY_ALERT_JOB), eq(jobs.status, 'a_faire')))
    .returning({ id: jobs.id });
  return rows.length > 0 ? 'Alertes de retard lancées. Regarde le terminal du serveur.' : 'Aucune alerte de retard en attente. Commence par : npm run simulate -- retard +20';
}

const WHY = {
  coupee: 'la question est coupée dans ses réglages (onglet Retards)',
  pas_de_numero: "il n'a pas de WhatsApp perso enregistré (Réglages, onglet Retards)",
  mauvais_jour: "aujourd'hui n'est pas un de ses jours (Réglages, onglet Retards)",
  hors_horaires: 'il est hors de ses horaires, en pause ou sur un créneau bloqué',
  aucun_rdv_dans_l_heure: "aucun de ses RDV ne commence dans l'heure qui vient",
  bouton_recent: 'il a touché à un bouton de retard il y a moins de 2 h',
  deja_envoyee: 'il a déjà reçu la question il y a moins de 2 h',
} as const;

/** `verif` : lance tout de suite la vérification « T'es à l'heure ? », ou dit pourquoi elle ne partirait pas. */
export async function simulateCheckin(db: Db, opts: { phoneNumberId: string; now: Date }): Promise<string> {
  const b = await barberOf(db, opts.phoneNumberId);
  const decision = await checkinDecision(db, b, opts.now, DEFAULT_POLICY);
  if (!decision.send) return `« T'es à l'heure ? » ne part pas à ${b.firstName} : ${WHY[decision.reason]}.`;
  await enqueue(db, { type: CHECKIN_JOB, runAt: opts.now, dedupeKey: `${CHECKIN_JOB}:simu:${opts.now.getTime()}`, maxAttempts: 1 });
  return `« T'es à l'heure ? » part à ${b.firstName} (${b.personalPhone}). Pour répondre : npm run simulate -- barber "+10"`;
}

/**
 * `bilan` : envoie tout de suite le bilan du salon, sur la semaine en cours arrêtée à maintenant.
 * Ses clés d'envoi sont à part : un essai ne bloque pas le vrai bilan de dimanche.
 */
export async function simulateSummary(db: Db, opts: { phoneNumberId: string; now: Date }): Promise<string> {
  const b = await barberOf(db, opts.phoneNumberId);
  const sunday = currentSunday(opts.now);
  const period = { from: periodEndingOn(sunday).from, to: opts.now };
  const messages = await buildSummaryMessages(db, { salonId: b.salonId, period, lateCancelHours: DEFAULT_POLICY.lateCancelHours });
  if (messages.length === 0) {
    return [
      'Aucun bilan à envoyer. Soit la semaine est sans activité, soit personne n\'a de numéro perso :',
      '  - barber : Réglages, onglet « Retards », champ « WhatsApp perso » ;',
      '  - gérant : écran du salon, onglet « Bilan ».',
    ].join('\n');
  }
  const preview = opts.now.toISOString();
  await enqueue(db, { type: SUMMARY_JOB, runAt: opts.now, payload: { salonId: b.salonId, sunday, preview }, dedupeKey: `bilan_essai:${b.salonId}:${preview}` });
  return [
    `${messages.length} message(s) de bilan en route. Regarde le terminal du serveur.`,
    ...messages.map((m) => {
      const content = freeContent(m.template);
      return `\n── à ${m.to.waId} (${m.template.def.name})\n${content.body}`;
    }),
  ].join('\n');
}

/** Numéro perso du barber : `barber <choix>` clique en son nom sur le dernier message qu'il a reçu. */
export async function barberPersonalPhone(db: Db, opts: { phoneNumberId: string }): Promise<string> {
  const b = await barberOf(db, opts.phoneNumberId);
  if (!b.personalPhone) throw new Error(`${b.firstName} n'a pas de WhatsApp perso enregistré (Réglages, onglet Retards).`);
  return b.personalPhone;
}

/** `delai` : les 5 minutes du barber sont écoulées pour tous les retards de clients en attente. */
export async function simulateLateTimeout(db: Db, opts: { now: Date }): Promise<string> {
  const waiting = await db
    .update(appointments)
    .set({ clientLateReportedAt: new Date(opts.now.getTime() - DEFAULT_POLICY.clientLateTimeoutMinutes * 60_000) })
    .where(and(isNotNull(appointments.clientLateReportedAt), isNull(appointments.clientLateDecision), inArray(appointments.status, [...UPCOMING_STATUSES])))
    .returning({ id: appointments.id });
  if (waiting.length === 0) return "Aucun client en retard n'attend de réponse.";
  await db
    .update(jobs)
    .set({ runAt: opts.now })
    .where(and(eq(jobs.type, TIMEOUT_JOB), eq(jobs.status, 'a_faire'), inArray(jobs.appointmentId, waiting.map((r) => r.id))));
  return 'Les 5 minutes sont passées sans réponse du barber : la place est gardée. Regarde le terminal du serveur.';
}

/** `imprevu journee` ou `imprevu 14:00 19:00` : aujourd'hui, comme depuis l'écran (confirmation comprise). */
export async function simulateImprevu(db: Db, opts: { phoneNumberId: string; args: string[]; now: Date }): Promise<string> {
  const b = await barberOf(db, opts.phoneNumberId);
  const day = parisDate(opts.now);
  const [from, to] = opts.args;
  let start: Date;
  let end: Date;
  if (from === 'journee') {
    start = parisDateTime(day, 0);
    end = parisDateTime(addDays(day, 1), 0);
  } else if (from && to && /^\d{2}:\d{2}$/.test(from) && /^\d{2}:\d{2}$/.test(to)) {
    start = parisDateTime(day, timeToMinutes(from));
    end = parisDateTime(day, timeToMinutes(to));
  } else {
    throw new Error('Usage : npm run simulate -- imprevu journee   |   imprevu 14:00 19:00');
  }
  const affected = await listAffected(db, { barberId: b.id, start, end, now: opts.now });
  const res = await applyImprevu(db, { barberId: b.id, start, end, now: opts.now });
  if (!res.ok) throw new Error('La fin doit être après le début.');
  if (res.cancelled === 0) return `Imprévu posé chez ${b.firstName} : aucun RDV à venir sur la plage.`;
  return [
    `Imprévu posé chez ${b.firstName} : ${res.cancelled} RDV annulé(s).`,
    ...affected.map((a) => `  ${heure(a.startsAt)} ${a.clientFirstName ?? 'Client'}`),
    'Le message part au client. Regarde le terminal du serveur, puis : npm run simulate -- choix "Autre jour"',
  ].join('\n');
}

/** `page` : le lien de la page publique « est-ce que mon barber a du retard ? » du prochain RDV de ce client. */
export async function simulatePublicPage(db: Db, opts: { waId: string; baseUrl: string; now: Date }): Promise<string> {
  const [a] = await db
    .select({ token: appointments.publicToken, startsAt: appointments.startsAt })
    .from(appointments)
    .innerJoin(clients, eq(clients.id, appointments.clientId))
    .where(and(eq(clients.waId, opts.waId), inArray(appointments.status, [...UPCOMING_STATUSES]), gt(appointments.endsAt, opts.now)))
    .orderBy(asc(appointments.startsAt))
    .limit(1);
  if (!a) return `Le client ${opts.waId} n'a aucun RDV à venir.`;
  return `Page du RDV de ${heure(a.startsAt)} :\n  ${opts.baseUrl}/r/${a.token}`;
}
