/**
 * Le parcours client 100 % boutons et listes (étape 2) :
 *   1er message (prestations en liste) → jour → créneau → récap [Oui] [Changer] → « C'est calé ✅ »
 *   « Modifier » / « Annuler » → ses RDV à venir → nouveau jour / confirmation d'annulation.
 *
 * Principes :
 * - Le RDV n'est écrit en base qu'au clic « Oui » (code unique dans le bouton, pris une seule fois).
 * - Où en est le client est enregistré dans `conversations` AVANT chaque envoi : un redémarrage
 *   du serveur ne fait rien perdre.
 * - Texte libre au milieu du parcours : on renvoie l'étape en cours une fois, puis on se tait
 *   (sauf si notre dernier message a été refusé par Meta : le client ne l'a pas reçu).
 * - Un message refusé par Meta ne compte pas dans le plafond.
 * - Plafond de messages par RDV (MAX_BOT_MESSAGES_PER_BOOKING) : au-delà, on passe la main au barber.
 * - « ℹ️ Infos du salon » : la fiche et le menu, dans un seul message.
 * - PS avis Google en bas de « C'est calé » : habitués seulement, au plus une fois tous les 60 jours.
 * - Barber complet : « Me prévenir » dans la liste des jours → jour complet → matin / après-midi / soir
 *   (→ ce barber ou « peu importe », si le report est activé) → inscription à la liste d'attente.
 * - Boutons des rappels (« Je viens », « J'annule ») et des offres (« Je la prends ») : traités ici,
 *   sans toucher à l'étape du parcours en cours.
 */
import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import {
  cancelAppointment,
  createAppointment,
  listUpcomingAppointments,
  UPCOMING_STATUSES,
  rescheduleAppointment,
  type UpcomingAppointment,
  type WriteResult,
} from '../agenda/appointments.js';
import { findBookableDays, findDaySlots, findFullDays, isSlotAvailable, type BarberSettings } from '../agenda/availability.js';
import { publicUrlFor } from '../agenda/public-link.js';
import { parisDate } from '../agenda/time.js';
import { choicesContent, findColleagueSlot, findImprevuAppointment, IMPREVU_IDS } from '../imprevu/imprevu.js';
import { CLIENT_LATE_IDS, findLateCandidate, mentionsLateness, reportClientLate, type LateCandidate } from '../delays/client-late.js';
import type { Db } from '../db/client.js';
import { appointments, barbers, clients, conversations, outboundMessages, services } from '../db/schema.js';
import { fr } from '../messages/fr.js';
import { parseReminderArg, REMINDER_IDS } from '../reminders/ids.js';
import { planAppointmentJobs } from '../reminders/jobs.js';
import { DEFAULT_POLICY, isPlageKey, plageRange, type PlageKey, type Policy } from '../reminders/rules.js';
import { registerEntry } from '../waitlist/entries.js';
import { claimOffer, enqueueFreedSlot } from '../waitlist/offers.js';
import type { InboundContent } from '../whatsapp/parse.js';
import type { SendResult, Sender } from '../whatsapp/sender.js';
import {
  claimToken,
  CONVERSATION_RESET_MS,
  EMPTY_FLOW,
  loadConversation,
  saveConversation,
  type Conversation,
  type ConversationPatch,
} from './conversation.js';
import * as S from './screens.js';

export interface FlowContext {
  db: Db;
  sender: Sender;
  log: FastifyBaseLogger;
  now: Date;
  maxBotMessages: number;
  number: { id: string; phoneNumberId: string };
  /**
   * Préfixe des clés d'envoi (« reply:<wamid reçu> ») : si le traitement d'un message est rejoué
   * par la file de tâches, les réponses déjà parties ne repartent pas.
   */
  sendKeyPrefix?: string;
  /** Règles métier (annulation tardive, durée des offres…). */
  policy?: Policy;
  /** Adresse publique du serveur : lien « Voir si … a du retard » dans « C'est calé ». */
  publicBaseUrl?: string | undefined;
  /** Report vers un collègue activé pour ce barber : « peu importe le barber » est proposé à la liste d'attente. */
  referralEnabled?: boolean;
  barber: BarberSettings & { firstName: string; status: 'salarie' | 'apprenti' | 'loueur'; ownProfile?: S.RenterOwnProfile };
  salon: S.SalonProfile & { id?: string; googleReviewUrl: string | null; reviewPsEnabled: boolean };
  client: { id: string; waId: string; rgpdNoticeSentAt: Date | null };
}

/** PS avis Google : au moins ce nombre de RDV honorés… */
export const REVIEW_PS_MIN_HONORED = 3;
/** … et pas plus d'un PS par client sur cette durée. */
export const REVIEW_PS_COOLDOWN_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Phrases ajoutées en tête d'un message renvoyé. */
const P = {
  relance: { tag: 'relance', text: fr.relanceBoutons },
  plusAJour: { tag: 'plus_a_jour', text: fr.plusAJour },
  tropTard: { tag: 'trop_tard_annule', text: fr.tropTardAnnule },
  creneauPris: { tag: 'creneau_pris', text: fr.creneauPris },
  jourPlein: { tag: 'jour_plein', text: fr.jourPlein },
  aucunRdv: { tag: 'aucun_rdv', text: fr.aucunRdv },
  rdvIntrouvable: { tag: 'rdv_introuvable', text: fr.rdvIntrouvable },
  placeLiberee: { tag: 'place_liberee', text: fr.placeLiberee },
  plageFinie: { tag: 'plage_finie', text: fr.attenteImpossible },
} satisfies Record<string, S.Prefix>;

const newToken = () => randomBytes(6).toString('base64url');
const keyed = (base: string, prefix?: S.Prefix) => (prefix ? `${base}+${prefix.tag}` : base);

type Intent = 'reserver' | 'modifier' | 'annuler';

export async function handleClientMessage(ctx: FlowContext, content: InboundContent): Promise<void> {
  const flow = new BookingFlow(ctx, await loadConversation(ctx.db, ctx.client.id, ctx.now));
  try {
    await flow.handle(content);
  } finally {
    await flow.save();
  }
}

class BookingFlow {
  private patch: ConversationPatch = {};
  private restartFlow = false;
  /** Nombre de messages envoyés pendant ce traitement (sert aux clés d'envoi). */
  private sentCount = 0;

  constructor(
    private readonly ctx: FlowContext,
    private readonly state: Conversation,
  ) {}

  // -------------------------------------------------------------------------
  // État
  // -------------------------------------------------------------------------

  private set(p: ConversationPatch): void {
    Object.assign(this.state, p);
    Object.assign(this.patch, p);
  }

  /** Passe à une étape (et oublie qu'on a déjà ramené le client aux boutons). */
  private go(step: Conversation['step'], p: ConversationPatch = {}): void {
    this.set({ ...p, step, nudged: false });
  }

  async save(): Promise<void> {
    const patch = this.patch;
    const restart = this.restartFlow;
    this.patch = {};
    this.restartFlow = false;
    await saveConversation(this.ctx.db, this.state.id, patch, restart);
  }

  /** Fin d'un parcours réussi : on repart de zéro, compteur de messages compris. */
  private finishFlow(token: string): void {
    this.go('aucune', { ...EMPTY_FLOW, botMessages: 0, doneToken: token });
    this.restartFlow = true;
  }

  // -------------------------------------------------------------------------
  // Envoi (avec plafond)
  // -------------------------------------------------------------------------

  /**
   * Envoie un écran. L'état est enregistré AVANT l'envoi. Renvoie null si rien n'est parti
   * (plafond atteint). `always` : confirmations d'une action faite, jamais bloquées par le plafond.
   */
  private async send(screen: S.Screen, opts: { always?: boolean; appointmentId?: string } = {}): Promise<SendResult | null> {
    await this.save();
    const max = this.ctx.maxBotMessages;
    if (!opts.always && this.state.botMessages >= max) {
      this.ctx.log.info('Plafond de messages atteint pour ce RDV : pas de réponse');
      return null;
    }
    const capReached = !opts.always && this.state.botMessages >= max - 1;
    const toSend = capReached ? S.capScreen(this.ctx.barber.firstName) : screen;
    const result = await this.ctx.sender.send({
      from: this.ctx.number,
      to: this.ctx.client.waId,
      clientId: this.ctx.client.id,
      appointmentId: opts.appointmentId ?? null,
      category: 'service',
      messageKey: toSend.key,
      content: toSend.content,
      ...(this.ctx.sendKeyPrefix ? { sendKey: `${this.ctx.sendKeyPrefix}:${this.sentCount++}` } : {}),
    });
    // Un message refusé par Meta n'a pas été reçu : il ne compte pas dans le plafond.
    if (result.ok) this.set({ botMessages: this.state.botMessages + 1 });
    else this.ctx.log.error({ outboundId: result.outboundId, error: result.error }, `Envoi échoué (${toSend.key})`);
    return capReached ? null : result;
  }

  // -------------------------------------------------------------------------
  // Données
  // -------------------------------------------------------------------------

  private async activeServices(): Promise<S.ServiceInfo[]> {
    return this.ctx.db
      .select({ id: services.id, name: services.name, durationMinutes: services.durationMinutes, priceCents: services.priceCents })
      .from(services)
      .where(and(eq(services.barberId, this.ctx.barber.id), eq(services.active, true)))
      .orderBy(asc(services.sortOrder), asc(services.name));
  }

  private async service(id: string | null): Promise<S.ServiceInfo | null> {
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return null;
    const [row] = await this.ctx.db
      .select({ id: services.id, name: services.name, durationMinutes: services.durationMinutes, priceCents: services.priceCents })
      .from(services)
      .where(and(eq(services.id, id), eq(services.barberId, this.ctx.barber.id), eq(services.active, true)));
    return row ?? null;
  }

  /** Fiche du salon telle que la voit ce client (null si rien à montrer). */
  private salonInfo(): string | null {
    const { status, ownProfile } = this.ctx.barber;
    return S.salonInfoText(this.ctx.salon, status === 'loueur' ? (ownProfile ?? S.EMPTY_RENTER_PROFILE) : null);
  }

  /**
   * PS avis Google : renvoie le lien s'il faut l'ajouter à « C'est calé », et note la date tout de
   * suite (en une seule requête, pour ne jamais l'envoyer deux fois). Conditions : lien renseigné,
   * option du salon activée, client avec au moins 3 RDV honorés, pas de PS depuis 60 jours.
   */
  private async claimReviewPs(): Promise<string | null> {
    const { googleReviewUrl, reviewPsEnabled } = this.ctx.salon;
    if (!googleReviewUrl || !reviewPsEnabled) return null;
    const cutoff = new Date(this.ctx.now.getTime() - REVIEW_PS_COOLDOWN_DAYS * DAY_MS);
    const claimed = await this.ctx.db
      .update(clients)
      .set({ lastReviewPsAt: this.ctx.now })
      .where(
        and(
          eq(clients.id, this.ctx.client.id),
          gte(clients.honoredCount, REVIEW_PS_MIN_HONORED),
          or(isNull(clients.lastReviewPsAt), lte(clients.lastReviewPsAt, cutoff)),
        ),
      )
      .returning({ id: clients.id });
    return claimed.length > 0 ? googleReviewUrl : null;
  }

  /** Le dernier message du bot à ce client, sur ce numéro, a-t-il été refusé par Meta ? */
  private async lastSendFailed(): Promise<boolean> {
    const [last] = await this.ctx.db
      .select({ status: outboundMessages.status })
      .from(outboundMessages)
      .where(and(eq(outboundMessages.clientId, this.ctx.client.id), eq(outboundMessages.whatsappNumberId, this.ctx.number.id)))
      .orderBy(desc(outboundMessages.createdAt))
      .limit(1);
    return last?.status === 'failed';
  }

  private get policy(): Policy {
    return this.ctx.policy ?? DEFAULT_POLICY;
  }

  private upcoming(): Promise<UpcomingAppointment[]> {
    return listUpcomingAppointments(this.ctx.db, { clientId: this.ctx.client.id, barberId: this.ctx.barber.id, now: this.ctx.now });
  }

  private isModifying(): boolean {
    return this.state.intent === 'modifier' && this.state.appointmentId !== null;
  }

  /** Le RDV qu'on est en train de déplacer, s'il est toujours à venir. */
  private async modifying(): Promise<UpcomingAppointment | null> {
    if (!this.isModifying()) return null;
    return (await this.upcoming()).find((a) => a.id === this.state.appointmentId) ?? null;
  }

  private query(durationMinutes: number) {
    return {
      barber: this.ctx.barber,
      durationMinutes,
      now: this.ctx.now,
      ignoreAppointmentId: this.isModifying() ? this.state.appointmentId : null,
    };
  }

  /** Rattache au RDV les messages envoyés pendant ce parcours (coût Meta par RDV, étape 6). */
  private async linkFlowMessages(appointmentId: string): Promise<void> {
    await this.ctx.db
      .update(outboundMessages)
      .set({ appointmentId })
      .where(
        and(
          eq(outboundMessages.clientId, this.ctx.client.id),
          eq(outboundMessages.whatsappNumberId, this.ctx.number.id),
          isNull(outboundMessages.appointmentId),
          gte(outboundMessages.createdAt, this.state.flowStartedAt),
        ),
      );
  }

  // -------------------------------------------------------------------------
  // Entrée
  // -------------------------------------------------------------------------

  async handle(content: InboundContent): Promise<void> {
    if (this.ctx.now.getTime() - this.state.lastInboundAt.getTime() > CONVERSATION_RESET_MS) {
      this.go('aucune', { ...EMPTY_FLOW, botMessages: 0 });
      this.restartFlow = true;
    }
    this.set({ lastInboundAt: this.ctx.now });
    await this.save();

    if (content.type === 'text') return this.onText(content.text);
    if (content.type === 'button_reply' || content.type === 'list_reply') return this.onClick(content.id);
  }

  private async onText(text: string): Promise<void> {
    if (mentionsLateness(text)) {
      const late = await this.lateCandidate();
      if (late) return this.askLateMinutes(late);
    }
    const step = this.state.step;
    if (step === 'aucune' || step === 'validation') return this.showWelcome();
    if (this.state.nudged) {
      // La relance n'est « déjà faite » que si le client l'a reçue : si notre dernier message a été
      // refusé par Meta (panne, mauvais token…), le client n'a rien vu, on renvoie l'étape.
      if (!(await this.lastSendFailed())) {
        this.ctx.log.info('Texte libre : client déjà ramené aux boutons à cette étape, pas de réponse');
        return;
      }
      this.ctx.log.info("Texte libre : notre dernier message n'est pas parti, on renvoie l'étape en cours");
    }
    await this.resendCurrent(P.relance);
    this.set({ nudged: true });
  }

  private async onClick(id: string): Promise<void> {
    const I = S.IDS;
    const arg = (prefix: string) => (id.startsWith(prefix) ? id.slice(prefix.length) : null);
    let v: string | null;

    if (id === I.reserver) return this.showServices(0, 'reserver');
    if (id === I.modifier) return this.startManage('modifier');
    if (id === I.annuler) return this.startManage('annuler');
    if (id === I.autrePrestation) return this.showServices(0);
    if (id === I.autreJour || id === I.changer) return this.showDays();
    if (id === I.annulerNonAncien) return this.keepAppointment(null);
    if ((v = arg(I.annulerNon)) !== null) return this.keepAppointment(v);
    if (id === I.infos) return this.showWelcome(undefined, true);
    if (id === I.retard) {
      const late = await this.lateCandidate();
      return late ? this.askLateMinutes(late) : this.showWelcome(P.plusAJour);
    }
    if ((v = arg(CLIENT_LATE_IDS.report)) !== null) return this.reportLate(v);
    if ((v = arg(IMPREVU_IDS.confirm)) !== null) return this.imprevuConfirm(v);
    if ((v = arg(IMPREVU_IDS.choice)) !== null) return this.imprevuChoice(v);
    if (id === I.attente) return this.showWaitlistDays();
    if ((v = arg(I.attenteJour)) !== null) return this.chooseWaitlistDay(v);
    if ((v = arg(I.attentePlage)) !== null) return this.chooseWaitlistPlage(v);
    if ((v = arg(I.attenteBarber)) !== null) return this.chooseWaitlistBarber(v);
    if ((v = arg(REMINDER_IDS.viens)) !== null) return this.reminderYes(v);
    if ((v = arg(REMINDER_IDS.annule)) !== null) return this.reminderNo(v);
    if ((v = arg(REMINDER_IDS.prendre)) !== null) return this.takeOffer(v);
    if ((v = arg(I.pagePrestations)) !== null) return this.showServices(Number(v) || 0);
    if ((v = arg(I.prestation)) !== null) return this.chooseService(v);
    if ((v = arg(I.jour)) !== null) return this.chooseDay(v);
    if ((v = arg(I.pageCreneaux)) !== null) return this.showSlotsPage(Number(v) || 0);
    if ((v = arg(I.creneau)) !== null) return this.chooseSlot(v);
    if ((v = arg(I.oui)) !== null) return this.confirmBooking(v);
    if ((v = arg(I.rdv)) !== null) return this.chooseAppointment(v);
    if ((v = arg(I.annulerOui)) !== null) return this.confirmCancel(v);

    this.ctx.log.info('Clic sur un bouton inconnu : on renvoie l’étape en cours');
    return this.resendCurrent(P.plusAJour);
  }

  /** Renvoie le message de l'étape en cours (texte libre, vieux bouton…). */
  private async resendCurrent(prefix: S.Prefix): Promise<void> {
    switch (this.state.step) {
      case 'prestation':
        return this.showServices(this.state.page, undefined, prefix);
      case 'jour':
        return this.showDays(prefix);
      case 'creneau': {
        const service = await this.service(this.state.serviceId);
        if (service && this.state.day) return this.showSlots(service, this.state.day, this.state.page, prefix);
        return this.showDays(prefix);
      }
      case 'recap':
        return this.resendRecap(prefix);
      case 'choix_rdv':
        return this.state.intent === 'modifier' || this.state.intent === 'annuler'
          ? this.startManage(this.state.intent, prefix)
          : this.showWelcome(prefix);
      case 'confirmation_annulation':
        return this.resendCancelConfirmation(prefix);
      default:
        return this.showWelcome(prefix);
    }
  }

  /** Un clic qui n'a plus de sens dans l'état actuel. */
  private async lostContext(): Promise<void> {
    if (this.isModifying()) return this.showServices(0, 'modifier', P.plusAJour);
    return this.showWelcome(P.plusAJour);
  }

  // -------------------------------------------------------------------------
  // Réserver
  // -------------------------------------------------------------------------

  /** 1er message, ou (infoMode) la fiche du salon suivie du même menu, dans le même message. */
  private async showWelcome(prefix?: S.Prefix, infoMode = false): Promise<void> {
    const [list, upcoming, late] = await Promise.all([this.activeServices(), this.upcoming(), this.lateCandidate()]);
    const salonInfo = this.salonInfo();
    const showsInfo = infoMode && salonInfo !== null;
    const withRgpd = this.ctx.client.rgpdNoticeSentAt === null && !showsInfo;
    this.go('menu', { ...EMPTY_FLOW });
    const screen = S.welcomeScreen({
      barberName: this.ctx.barber.firstName,
      services: list,
      upcoming,
      withRgpd,
      salonInfo,
      infoMode: showsInfo,
      lateRow: late !== null && !late.reported,
      prefix,
    });
    const result = await this.send(screen);
    // En simulation, la phrase RGPD n'a pas vraiment été reçue : on ne la marque pas comme envoyée.
    if (withRgpd && result?.ok && !result.simulated) {
      await this.ctx.db.update(clients).set({ rgpdNoticeSentAt: new Date() }).where(eq(clients.id, this.ctx.client.id));
    }
  }

  private async showServices(page: number, forcedIntent?: Intent, prefix?: S.Prefix): Promise<void> {
    const list = await this.activeServices();
    if (list.length === 0) return this.showWelcome(prefix);
    const intent: Intent = forcedIntent ?? (this.isModifying() ? 'modifier' : 'reserver');
    const screen = S.servicesScreen(list, page, prefix);
    this.go('prestation', {
      intent,
      page: screen.page,
      serviceId: null,
      day: null,
      slotStartsAt: null,
      pendingToken: null,
      ...(intent === 'reserver' ? { appointmentId: null } : {}),
    });
    await this.send(screen);
  }

  private async chooseService(serviceId: string): Promise<void> {
    const service = await this.service(serviceId);
    if (!service) return this.showServices(0, undefined, P.plusAJour);
    const intent: Intent = this.isModifying() ? 'modifier' : 'reserver';
    this.set({ intent, serviceId: service.id, ...(intent === 'reserver' ? { appointmentId: null } : {}) });
    return this.showDays();
  }

  private async showDays(prefix?: S.Prefix): Promise<void> {
    const service = await this.service(this.state.serviceId);
    if (!service) return this.lostContext();
    const modifying = await this.modifying();
    if (this.isModifying() && !modifying) return this.showWelcome(P.rdvIntrouvable);

    const days = await findBookableDays(this.ctx.db, this.query(service.durationMinutes));
    // La liste d'attente n'a de sens que pour une nouvelle réservation, et si un jour est complet.
    const fullDays = modifying ? [] : await findFullDays(this.ctx.db, this.query(service.durationMinutes));
    this.go('jour', { day: null, page: 0, slotStartsAt: null, pendingToken: null });
    await this.send(S.daysScreen({ service, days, today: parisDate(this.ctx.now), modifying, waitlist: fullDays.length > 0, prefix }));
  }

  private async chooseDay(date: string): Promise<void> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return this.resendCurrent(P.plusAJour);
    const service = await this.service(this.state.serviceId);
    if (!service) return this.lostContext();
    return this.showSlots(service, date, 0);
  }

  private async showSlotsPage(page: number): Promise<void> {
    const service = await this.service(this.state.serviceId);
    if (!service || !this.state.day) return this.lostContext();
    return this.showSlots(service, this.state.day, page);
  }

  private async showSlots(service: S.ServiceInfo, date: string, page: number, prefix?: S.Prefix): Promise<void> {
    const slots = await findDaySlots(this.ctx.db, this.query(service.durationMinutes), date);
    if (slots.length === 0) return this.showDays(prefix ?? P.jourPlein);
    const screen = S.slotsScreen({ service, date, slots, page, prefix });
    this.go('creneau', { day: date, page: screen.page, slotStartsAt: null, pendingToken: null });
    await this.send(screen);
  }

  private async chooseSlot(iso: string): Promise<void> {
    const start = new Date(iso);
    if (Number.isNaN(start.getTime())) return this.resendCurrent(P.plusAJour);
    const service = await this.service(this.state.serviceId);
    if (!service) return this.lostContext();
    const modifying = await this.modifying();
    if (this.isModifying() && !modifying) return this.showWelcome(P.rdvIntrouvable);

    if (!(await isSlotAvailable(this.ctx.db, this.query(service.durationMinutes), start))) {
      return this.showSlots(service, parisDate(start), 0, P.creneauPris);
    }
    const token = newToken();
    this.go('recap', { day: parisDate(start), slotStartsAt: start, pendingToken: token });
    await this.send(S.recapScreen({ start, service, token, oldStart: modifying?.startsAt }));
  }

  private async resendRecap(prefix: S.Prefix): Promise<void> {
    const service = await this.service(this.state.serviceId);
    const start = this.state.slotStartsAt;
    const token = this.state.pendingToken;
    if (!service || !start || !token) return this.showWelcome(prefix);
    const modifying = await this.modifying();
    if (this.isModifying() && !modifying) return this.showWelcome(P.rdvIntrouvable);
    if (!(await isSlotAvailable(this.ctx.db, this.query(service.durationMinutes), start))) {
      return this.showSlots(service, parisDate(start), 0, P.creneauPris);
    }
    this.go('recap');
    await this.send(S.recapScreen({ start, service, token, oldStart: modifying?.startsAt, prefix }));
  }

  /** Clic sur « Oui » : on prend le code, on revérifie, on écrit le RDV. */
  private async confirmBooking(token: string): Promise<void> {
    const previousDone = this.state.doneToken;
    if (!(await claimToken(this.ctx.db, this.state.id, token))) return this.staleClick(token);
    // Déjà écrit en base par claimToken : on aligne juste la copie en mémoire.
    Object.assign(this.state, { step: 'validation', pendingToken: null, doneToken: token });

    const service = await this.service(this.state.serviceId);
    const start = this.state.slotStartsAt;
    if (!service || !start) {
      this.set({ doneToken: previousDone });
      return this.showWelcome(P.plusAJour);
    }
    const modifying = await this.modifying();
    if (this.isModifying() && !modifying) return this.showWelcome(P.rdvIntrouvable);

    const choice = { serviceId: service.id, startsAt: start, durationMinutes: service.durationMinutes, priceCents: service.priceCents };
    let result: WriteResult;
    if (!(await isSlotAvailable(this.ctx.db, this.query(service.durationMinutes), start))) {
      result = { ok: false, reason: 'pris' };
    } else if (modifying) {
      result = await rescheduleAppointment(this.ctx.db, { ...choice, appointmentId: modifying.id, clientId: this.ctx.client.id, now: this.ctx.now });
    } else {
      result = await createAppointment(this.ctx.db, { ...choice, barberId: this.ctx.barber.id, clientId: this.ctx.client.id });
    }

    if (!result.ok) {
      this.set({ doneToken: previousDone });
      if (result.reason === 'introuvable') return this.showWelcome(P.rdvIntrouvable);
      this.ctx.log.info('Créneau pris entre le récap et le « Oui » : on repropose les créneaux');
      return this.showSlots(service, parisDate(start), 0, P.creneauPris);
    }

    await this.linkFlowMessages(result.appointmentId);
    // Rappel, message du matin, honoré : planifiés (déplacement : de nouvelles tâches, les anciennes sont ignorées).
    await planAppointmentJobs(this.ctx.db, { appointmentId: result.appointmentId, now: this.ctx.now });
    // L'ancien créneau d'un RDV déplacé se libère : liste d'attente.
    if (modifying) {
      await enqueueFreedSlot(
        this.ctx.db,
        { barberId: this.ctx.barber.id, startsAt: modifying.startsAt, eventId: `${modifying.id}:r${this.ctx.now.getTime()}`, excludeClientId: this.ctx.client.id },
        this.ctx.now,
      );
    }
    // PS avis Google : seulement pour un nouveau RDV, pas pour une modification.
    const reviewUrl = modifying ? null : await this.claimReviewPs();
    await this.send(
      S.confirmationScreen({
        kind: modifying ? 'modifie' : 'cree',
        barberName: this.ctx.barber.firstName,
        start,
        serviceName: service.name,
        priceCents: service.priceCents,
        salonName: this.ctx.salon.name,
        address: this.ctx.salon.address,
        reviewUrl,
        delayUrl: await publicUrlFor(this.ctx.db, this.ctx.publicBaseUrl, result.appointmentId),
      }),
      { always: true, appointmentId: result.appointmentId },
    );
    this.finishFlow(token);
  }

  /** « Oui » dont le code n'est plus attendu : double clic (silence) ou vieux message. */
  private async staleClick(token: string): Promise<void> {
    const [fresh] = await this.ctx.db
      .select({ doneToken: conversations.doneToken })
      .from(conversations)
      .where(eq(conversations.id, this.state.id));
    if (fresh?.doneToken === token) {
      this.ctx.log.info('Bouton déjà traité (double clic) : pas de réponse');
      return;
    }
    return this.resendCurrent(P.plusAJour);
  }

  // -------------------------------------------------------------------------
  // Modifier / annuler
  // -------------------------------------------------------------------------

  private async startManage(intent: 'modifier' | 'annuler', prefix?: S.Prefix): Promise<void> {
    const upcoming = await this.upcoming();
    if (upcoming.length === 0) return this.showWelcome(P.aucunRdv);
    // Un seul RDV : on saute la liste (un message de moins).
    if (upcoming.length === 1) return this.manage(upcoming[0]!, intent, prefix);
    this.go('choix_rdv', { ...EMPTY_FLOW, intent });
    await this.send(S.chooseAppointmentScreen(upcoming, intent, prefix));
  }

  private async chooseAppointment(appointmentId: string): Promise<void> {
    const intent = this.state.intent;
    if (intent !== 'modifier' && intent !== 'annuler') return this.resendCurrent(P.plusAJour);
    const appt = (await this.upcoming()).find((a) => a.id === appointmentId);
    if (!appt) return this.startManage(intent, P.rdvIntrouvable);
    return this.manage(appt, intent);
  }

  private async manage(appt: UpcomingAppointment, intent: 'modifier' | 'annuler', prefix?: S.Prefix): Promise<void> {
    if (intent === 'annuler') {
      const token = newToken();
      this.go('confirmation_annulation', { ...EMPTY_FLOW, intent, appointmentId: appt.id, pendingToken: token });
      await this.send(S.confirmCancelScreen(appt, token, prefix));
      return;
    }
    const service = await this.service(appt.serviceId);
    this.set({ ...EMPTY_FLOW, intent: 'modifier', appointmentId: appt.id, serviceId: service?.id ?? null });
    if (!service) return this.showServices(0, 'modifier', prefix);
    return this.showDays(prefix);
  }

  private async resendCancelConfirmation(prefix: S.Prefix): Promise<void> {
    const appt = (await this.upcoming()).find((a) => a.id === this.state.appointmentId);
    const token = this.state.pendingToken;
    if (!appt || !token) return this.showWelcome(prefix);
    this.go('confirmation_annulation');
    await this.send(S.confirmCancelScreen(appt, token, prefix));
  }

  private async confirmCancel(token: string): Promise<void> {
    if (!(await claimToken(this.ctx.db, this.state.id, token))) return this.staleClick(token);
    Object.assign(this.state, { step: 'validation', pendingToken: null, doneToken: token });

    const appt = (await this.upcoming()).find((a) => a.id === this.state.appointmentId);
    const result = appt
      ? await cancelAppointment(this.ctx.db, {
          appointmentId: appt.id,
          clientId: this.ctx.client.id,
          now: this.ctx.now,
          lateCancelHours: this.policy.lateCancelHours,
        })
      : null;
    if (!appt || !result?.ok) return this.showWelcome(P.rdvIntrouvable);

    await enqueueFreedSlot(
      this.ctx.db,
      { barberId: this.ctx.barber.id, startsAt: appt.startsAt, eventId: `${appt.id}:c`, excludeClientId: this.ctx.client.id },
      this.ctx.now,
    );
    await this.linkFlowMessages(appt.id);
    await this.send(S.cancelledScreen(appt), { always: true, appointmentId: appt.id });
    this.finishFlow(token);
  }

  // -------------------------------------------------------------------------
  // Rappels : « Je viens » / « J'annule »
  // -------------------------------------------------------------------------

  /** Le RDV visé par un bouton de rappel : même id ET même heure, sinon le message n'est plus à jour. */
  private async reminderTarget(arg: string) {
    const ref = parseReminderArg(arg);
    if (!ref) return null;
    const [a] = await this.ctx.db
      .select({
        id: appointments.id,
        status: appointments.status,
        startsAt: appointments.startsAt,
        endsAt: appointments.endsAt,
        barberId: appointments.barberId,
        cancelledBy: appointments.cancelledBy,
      })
      .from(appointments)
      .where(and(eq(appointments.id, ref.appointmentId), eq(appointments.clientId, this.ctx.client.id)));
    return a && a.startsAt.getTime() === ref.startsAtMs ? a : null;
  }

  /** « Je viens » : RDV confirmé, AUCUNE réponse (pas d'accusé de réception inutile). */
  private async reminderYes(arg: string): Promise<void> {
    const a = await this.reminderTarget(arg);
    if (!a) return this.lostContext();
    if (a.status === 'annule') return a.cancelledBy === 'systeme' ? this.showWelcome(P.placeLiberee) : this.lostContext();
    if (!(UPCOMING_STATUSES as readonly string[]).includes(a.status)) return this.lostContext();
    await this.ctx.db
      .update(appointments)
      .set({ status: 'confirme', updatedAt: sql`now()` })
      .where(and(eq(appointments.id, a.id), inArray(appointments.status, [...UPCOMING_STATUSES])));
  }

  /** « J'annule » : RDV annulé, créneau proposé à la liste d'attente. */
  private async reminderNo(arg: string): Promise<void> {
    const a = await this.reminderTarget(arg);
    if (!a) return this.lostContext();
    if (a.status === 'annule') return a.cancelledBy === 'systeme' ? this.showWelcome(P.placeLiberee) : this.lostContext();
    const result = await cancelAppointment(this.ctx.db, {
      appointmentId: a.id,
      clientId: this.ctx.client.id,
      now: this.ctx.now,
      lateCancelHours: this.policy.lateCancelHours,
    });
    if (!result.ok) return this.lostContext();
    await enqueueFreedSlot(
      this.ctx.db,
      { barberId: a.barberId, startsAt: a.startsAt, eventId: `${a.id}:c`, excludeClientId: this.ctx.client.id },
      this.ctx.now,
    );
    await this.send(
      S.cancelledScreen({ id: a.id, startsAt: a.startsAt, endsAt: a.endsAt, serviceId: null, serviceName: null, priceCents: 0 }),
      { always: true, appointmentId: a.id },
    );
    this.finishFlow(newToken());
  }

  // -------------------------------------------------------------------------
  // Retard du client
  // -------------------------------------------------------------------------

  private lateCandidate(): Promise<LateCandidate | null> {
    return findLateCandidate(this.ctx.db, { clientId: this.ctx.client.id, barberId: this.ctx.barber.id, now: this.ctx.now });
  }

  /** Demande « t'as combien de retard ? », sans toucher à l'étape du parcours en cours. */
  private async askLateMinutes(late: LateCandidate): Promise<void> {
    await this.send(late.reported ? S.lateTextScreen('dejaNote') : S.lateMinutesScreen(late), { appointmentId: late.id });
  }

  private async reportLate(arg: string): Promise<void> {
    const r = await reportClientLate(this.ctx.db, { arg, clientId: this.ctx.client.id, now: this.ctx.now, policy: this.policy });
    if (r === 'invalide') return this.lostContext();
    if (r === 'deja') {
      this.ctx.log.info('Retard déjà annoncé pour ce RDV (double clic) : pas de réponse');
      return;
    }
    await this.send(S.lateTextScreen('note'), { always: true });
  }

  // -------------------------------------------------------------------------
  // Imprévu du barber : ses choix, côté client
  // -------------------------------------------------------------------------

  /** « im:<rdv>:<r|c|j|n> » : Reprendre RDV (modèle) · Prendre avec un collègue · Autre jour · J'annule. */
  private async imprevuChoice(arg: string): Promise<void> {
    const [id, code] = arg.split(':');
    const a = id ? await findImprevuAppointment(this.ctx.db, { appointmentId: id, clientId: this.ctx.client.id }) : null;
    if (!a) return this.lostContext();
    const linked = { always: true, appointmentId: a.id };
    switch (code) {
      case 'r': {
        const colleague = await findColleagueSlot(this.ctx.db, { appointmentId: a.id, now: this.ctx.now });
        await this.send({ key: 'imprevu_choix', content: choicesContent(a.id, fr.imprevu.onFaitComment(a.startsAt), colleague) }, linked);
        return;
      }
      case 'c':
        return this.imprevuRecap(a);
      case 'j':
        return this.imprevuOtherDay(a.serviceId);
      case 'n':
        await this.send({ key: 'imprevu_refus', content: { type: 'text', body: fr.imprevu.pasDeSouci } }, linked);
        this.go('aucune', { ...EMPTY_FLOW });
        return;
      default:
        return this.lostContext();
    }
  }

  private async imprevuOtherDay(serviceId: string | null, prefix?: S.Prefix): Promise<void> {
    const service = await this.service(serviceId);
    if (!service) return this.showServices(0, 'reserver', prefix);
    this.set({ ...EMPTY_FLOW, intent: 'reserver', serviceId: service.id });
    return this.showDays(prefix);
  }

  /** « Prendre avec Yanis » : récap d'abord. Le RDV n'est écrit qu'au « Oui », comme partout. */
  private async imprevuRecap(a: { id: string; serviceId: string | null }, prefix?: S.Prefix): Promise<void> {
    const slot = await findColleagueSlot(this.ctx.db, { appointmentId: a.id, now: this.ctx.now });
    if (!slot) return this.imprevuOtherDay(a.serviceId, { tag: 'plus_de_collegue', text: fr.imprevu.plusDePlace });
    const token = newToken();
    this.go('menu', { ...EMPTY_FLOW, pendingToken: token });
    await this.send({
      key: keyed('imprevu_recap', prefix),
      content: {
        type: 'buttons',
        body: [prefix?.text, fr.imprevu.recap(slot.barberName, slot.startsAt, slot.serviceName)].filter(Boolean).join('\n'),
        buttons: [
          { id: `${IMPREVU_IDS.confirm}${a.id}:${slot.startsAt.getTime()}:${token}`, title: fr.oui },
          { id: S.IDS.changer, title: fr.changer },
        ],
      },
    });
    // « Changer » ramène aux jours de ce barber, avec la même prestation.
    this.set({ intent: 'reserver', serviceId: (await this.service(a.serviceId))?.id ?? null });
  }

  /** « Oui » du récap chez le collègue : « im_oui:<rdv annulé>:<heure en ms>:<code> ». */
  private async imprevuConfirm(arg: string): Promise<void> {
    const [id, ms, token] = arg.split(':');
    if (!id || !ms || !token) return this.lostContext();
    const previousDone = this.state.doneToken;
    if (!(await claimToken(this.ctx.db, this.state.id, token))) return this.staleClick(token);
    Object.assign(this.state, { step: 'validation', pendingToken: null, doneToken: token });

    const a = await findImprevuAppointment(this.ctx.db, { appointmentId: id, clientId: this.ctx.client.id });
    if (!a) {
      this.set({ doneToken: previousDone });
      return this.lostContext();
    }
    // On recalcule : le créneau doit toujours être le meilleur libre, à l'heure montrée au client.
    const slot = await findColleagueSlot(this.ctx.db, { appointmentId: a.id, now: this.ctx.now });
    const result =
      slot && slot.startsAt.getTime() === Number(ms)
        ? await createAppointment(this.ctx.db, { ...slot, clientId: this.ctx.client.id, source: 'report_collegue' })
        : ({ ok: false, reason: 'pris' } as const);
    if (!slot || !result.ok) {
      this.set({ doneToken: previousDone });
      return this.imprevuRecap(a, P.creneauPris);
    }

    await this.linkFlowMessages(result.appointmentId);
    await planAppointmentJobs(this.ctx.db, { appointmentId: result.appointmentId, now: this.ctx.now });
    await this.send(
      S.confirmationScreen({
        kind: 'cree',
        barberName: slot.barberName,
        start: slot.startsAt,
        serviceName: slot.serviceName,
        priceCents: slot.priceCents,
        salonName: this.ctx.salon.name,
        address: this.ctx.salon.address,
        delayUrl: await publicUrlFor(this.ctx.db, this.ctx.publicBaseUrl, result.appointmentId),
        manageLine: fr.imprevu.gererChezCollegue(slot.barberName),
      }),
      { always: true, appointmentId: result.appointmentId },
    );
    this.finishFlow(token);
  }

  // -------------------------------------------------------------------------
  // Liste d'attente : inscription et « Je la prends »
  // -------------------------------------------------------------------------

  private async showWaitlistDays(prefix?: S.Prefix): Promise<void> {
    const service = await this.service(this.state.serviceId);
    if (!service || this.isModifying()) return this.lostContext();
    const full = await findFullDays(this.ctx.db, this.query(service.durationMinutes));
    if (full.length === 0) return this.showDays(prefix);
    this.go('jour');
    await this.send(S.waitlistDaysScreen(service, full, prefix));
  }

  private async chooseWaitlistDay(date: string): Promise<void> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return this.resendCurrent(P.plusAJour);
    if (!(await this.service(this.state.serviceId))) return this.lostContext();
    this.go('jour');
    await this.send(S.waitlistPlageScreen(date));
  }

  /** Faut-il demander « ce barber seulement, ou peu importe » ? Seulement si le report est activé et qu'il y a un collègue. */
  private async canChooseAnyBarber(): Promise<boolean> {
    if (!this.ctx.referralEnabled || !this.ctx.salon.id) return false;
    const [r] = await this.ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(barbers)
      .where(and(eq(barbers.salonId, this.ctx.salon.id), ne(barbers.id, this.ctx.barber.id), eq(barbers.active, true)));
    return (r?.n ?? 0) > 0;
  }

  private async chooseWaitlistPlage(arg: string): Promise<void> {
    const [date, key] = arg.split(':');
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !key || !isPlageKey(key)) return this.resendCurrent(P.plusAJour);
    if (await this.canChooseAnyBarber()) {
      this.go('jour');
      await this.send(S.waitlistBarberScreen(date, key, this.ctx.barber.firstName));
      return;
    }
    return this.registerWaitlist(date, key, false);
  }

  private async chooseWaitlistBarber(arg: string): Promise<void> {
    const [date, key, who] = arg.split(':');
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !key || !isPlageKey(key) || (who !== 's' && who !== 't')) {
      return this.resendCurrent(P.plusAJour);
    }
    return this.registerWaitlist(date, key, who === 't');
  }

  private async registerWaitlist(date: string, key: PlageKey, anyBarber: boolean): Promise<void> {
    const service = await this.service(this.state.serviceId);
    if (!service || !this.ctx.salon.id) return this.lostContext();
    const { from, to } = plageRange(date, key);
    const entry = await registerEntry(this.ctx.db, {
      clientId: this.ctx.client.id,
      salonId: this.ctx.salon.id,
      barberId: anyBarber ? null : this.ctx.barber.id,
      serviceId: service.id,
      from,
      to,
      now: this.ctx.now,
    });
    if (!entry) return this.showWaitlistDays(P.plageFinie);
    const text = entry.created ? fr.attenteNotee(date, fr.plages[key], anyBarber ? null : this.ctx.barber.firstName) : fr.attenteDejaNotee;
    await this.send(S.waitlistDoneScreen(text), { always: true });
    this.go('aucune', { ...EMPTY_FLOW, botMessages: 0 });
    this.restartFlow = true;
  }

  /** « Je la prends » : premier clic gagnant (la contrainte d'exclusion Postgres tranche). */
  private async takeOffer(offerId: string): Promise<void> {
    const r = await claimOffer(this.ctx.db, { offerId, clientId: this.ctx.client.id, now: this.ctx.now });
    switch (r.kind) {
      case 'introuvable':
        return this.lostContext();
      case 'deja_prise':
        this.ctx.log.info('Offre déjà prise (double clic) : pas de réponse');
        return;
      case 'perdu':
        await this.send(S.offerLostScreen(), { always: true });
        return;
      case 'expire':
        await this.send(S.offerExpiredScreen(), { always: true });
        return;
      case 'ok': {
        await planAppointmentJobs(this.ctx.db, { appointmentId: r.appointmentId, now: this.ctx.now });
        const reviewUrl = await this.claimReviewPs();
        await this.send(
          S.confirmationScreen({
            kind: 'cree',
            barberName: r.barberName,
            start: r.startsAt,
            serviceName: r.serviceName,
            priceCents: r.priceCents,
            salonName: this.ctx.salon.name,
            address: this.ctx.salon.address,
            reviewUrl,
            delayUrl: await publicUrlFor(this.ctx.db, this.ctx.publicBaseUrl, r.appointmentId),
          }),
          { always: true, appointmentId: r.appointmentId },
        );
        this.finishFlow(newToken());
      }
    }
  }

  /**
   * « Non, je garde ». Un bouton déjà envoyé ne peut pas être grisé : il reste cliquable.
   * - Pendant la confirmation : rien ne change, et aucun message (pas d'accusé inutile).
   * - Après « Oui, j'annule » sur ce même message : « Trop tard », et on repropose de réserver.
   * - Vieux message sans rapport (ou ancien bouton sans code) : « plus à jour » + menu.
   */
  private async keepAppointment(token: string | null): Promise<void> {
    if (this.state.step === 'confirmation_annulation' && (token === null || token === this.state.pendingToken)) {
      this.go('aucune', { ...EMPTY_FLOW });
      return;
    }
    if (token !== null && token === this.state.doneToken) return this.showServices(0, 'reserver', P.tropTard);
    return this.showWelcome(P.plusAJour);
  }
}
