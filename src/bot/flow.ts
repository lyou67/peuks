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
 * - Numéro du salon : « Avec qui ? » (habitué : « Avec Luffy comme d'habitude ? »), ou « Peu
 *   importe » (créneaux de tous les barbers réunis).
 * - Report : les jours complets où un collègue a de la place. Même numéro → tout se passe ici ;
 *   autre numéro → lien wa.me avec un code « RDV-7F3K », repris par le bot du collègue.
 * - Salutation miroir : « Wesh » → « Wesh ! Ici le WhatsApp de… ».
 * - Formulaire WhatsApp activé pour le salon : il remplace le menu et tout ce qui suit (src/flows/).
 *   Les boutons ci-dessus restent le secours : client qui écrit BOUTONS, refus de Meta, lenteur.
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
import { findBookableDays, findDaySlotDetails, findDaySlots, findFullDays, isSlotAvailable } from '../agenda/availability.js';
import { suggestSlots } from '../agenda/slots.js';
import { publicUrlFor } from '../agenda/public-link.js';
import {
  candidatesFor,
  findAbsences,
  findTeamDays,
  findTeamFullDays,
  findTeamSlots,
  loadServices,
  mergeServices,
  serviceForClient,
  type TeamBarber,
  type TeamSlot,
} from '../agenda/team.js';
import { parisDate } from '../agenda/time.js';
import { claimReferralCode, parseReferralCode } from '../referral/codes.js';
import { findColleagueOptions, onSameNumber, referralStillOk, type ColleagueOption } from '../referral/colleagues.js';
import { referralUrl } from '../flows/after.js';
import { createFormSession, EMPTY_FORM, prefilledForm, switchToButtons, type FormState } from '../flows/session.js';
import { canRefer, receivesReferral, sendsReferral } from '../referral/rules.js';
import { choicesContent, findColleagueSlot, findImprevuAppointment, IMPREVU_IDS } from '../imprevu/imprevu.js';
import { CLIENT_LATE_IDS, findLateCandidate, mentionsLateness, reportClientLate, type LateCandidate } from '../delays/client-late.js';
import type { Db } from '../db/client.js';
import { appointments, clients, conversations, flowSessions, outboundMessages } from '../db/schema.js';
import { fr } from '../messages/fr.js';
import { parseReminderArg, REMINDER_IDS } from '../reminders/ids.js';
import { planAppointmentJobs } from '../reminders/jobs.js';
import { DEFAULT_POLICY, isPlageKey, plageRange, type PlageKey, type Policy } from '../reminders/rules.js';
import { registerEntry } from '../waitlist/entries.js';
import { claimOffer, enqueueFreedSlot } from '../waitlist/offers.js';
import type { InboundContent } from '../whatsapp/parse.js';
import { META_REFUSAL, type SendResult, type Sender } from '../whatsapp/sender.js';
import {
  claimToken,
  CONVERSATION_RESET_MS,
  EMPTY_FLOW,
  loadConversation,
  saveConversation,
  type Conversation,
  type ConversationPatch,
} from './conversation.js';
import { detectGreeting, isOnlyGreeting } from './greeting.js';
import { claimReviewPs, linkFlowMessages } from './booked.js';
import { recordMisunderstood, type MisunderstoodType } from '../incompris/record.js';
import { eraseClient, hideSentMessage, isEraseWord } from '../privacy/erase.js';
import * as S from './screens.js';

export interface FlowContext {
  db: Db;
  sender: Sender;
  log: FastifyBaseLogger;
  now: Date;
  /** Plafonds par RDV : avec le formulaire, avec les boutons. */
  maxBotMessages: { form: number; buttons: number };
  /** Le formulaire de réservation. Absent : boutons. `blocked` : activé, mais en panne en ce moment. */
  form: { flowId: string; blocked: 'refus' | 'lenteur' | null } | null;
  /** `barberId` null = numéro du salon : le bot demande « Avec qui ? ». */
  number: { id: string; phoneNumberId: string; barberId: string | null; dedicated: boolean };
  /**
   * Préfixe des clés d'envoi (« reply:<wamid reçu> ») : si le traitement d'un message est rejoué
   * par la file de tâches, les réponses déjà parties ne repartent pas.
   */
  sendKeyPrefix?: string;
  /** Règles métier (annulation tardive, durée des offres…). */
  policy?: Policy;
  /** Adresse publique du serveur : lien « Voir si … a du retard » dans « C'est calé ». */
  publicBaseUrl?: string | undefined;
  /** Les barbers du salon (report, « Avec qui ? »). */
  team: TeamBarber[];
  salon: S.SalonProfile & { id: string; googleReviewUrl: string | null; reviewPsEnabled: boolean };
  client: { id: string; waId: string; rgpdNoticeSentAt: Date | null; greeting: string | null };
}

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

/** « BOUTONS », « bouton. » : le formulaire ne s'ouvre pas chez lui. */
const isButtonsWord = (text: string) => /^\s*boutons?[\s.!]*$/i.test(text);

const MANAGE = /^(?:je (?:veux|voudrais|peux|dois) )?(?:(annuler|annule|j annule)|deplacer|modifier|changer|reporter|decaler)(?: (?:mon |le |de |d |l )?(?:rdv|rendez vous|heure))?$/;
/** Un message qui ne dit que « annuler » ou « déplacer mon rdv ». Une phrase plus longue : l'IA, plus tard. */
export function manageIntent(text: string): 'modifier' | 'annuler' | null {
  const plain = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
  const m = MANAGE.exec(plain);
  return m ? (m[1] ? 'annuler' : 'modifier') : null;
}


async function withFlow(ctx: FlowContext, run: (flow: BookingFlow) => Promise<void>): Promise<void> {
  const flow = new BookingFlow(ctx, await loadConversation(ctx.db, ctx.client.id, ctx.now));
  try {
    await run(flow);
  } finally {
    await flow.save();
  }
}

export const handleClientMessage = (ctx: FlowContext, content: InboundContent) => withFlow(ctx, (flow) => flow.handle(content));

/** Meta a refusé le formulaire après coup (statut « failed ») : le menu à boutons, sans attendre le client. */
export const sendButtonsMenu = (ctx: FlowContext) => withFlow(ctx, (flow) => flow.showButtons());

class BookingFlow {
  private patch: ConversationPatch = {};
  private restartFlow = false;
  /** Nombre de messages envoyés pendant ce traitement (sert aux clés d'envoi). */
  private sentCount = 0;
  /** Un parcours était commencé quand ce message est arrivé. */
  private inFlow = false;
  /** Meta vient de refuser le formulaire, ou le client veut les boutons. */
  private formOff = false;
  /** On répond à un clic ou à une demande claire, pas à un message qu'on ne comprend pas. */
  private asked = false;

  constructor(
    private readonly ctx: FlowContext,
    private readonly state: Conversation,
  ) {}

  // -------------------------------------------------------------------------
  // Qui coupe ?
  // -------------------------------------------------------------------------

  private byId(id: string | null): TeamBarber | null {
    return (id && this.ctx.team.find((b) => b.id === id)) || null;
  }

  /** Le barber du parcours : celui choisi dans la conversation, sinon celui du numéro. */
  private get current(): TeamBarber | null {
    return this.byId(this.state.barberId ?? this.ctx.number.barberId);
  }

  /** Comme `current`, là où un barber est forcément choisi. */
  private get barber(): TeamBarber {
    const b = this.current;
    if (!b) throw new Error('Aucun barber choisi à cette étape');
    return b;
  }

  private get salonNumber(): boolean {
    return this.ctx.number.barberId === null;
  }

  /** Sur un numéro de salon : les salariés et apprentis. Un loueur a son propre numéro (§5). */
  private get chairs(): TeamBarber[] {
    return this.ctx.team.filter((b) => b.status !== 'loueur');
  }

  /** Il faut un barber (ou « Peu importe ») pour aller plus loin. */
  private get needsChoice(): boolean {
    return !this.state.anyBarber && !this.current;
  }

  private get barberLabel(): string {
    return this.current?.firstName ?? this.ctx.salon.name;
  }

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
   * Envoie un écran. L'état est enregistré AVANT l'envoi.
   * Plafond : il ne vise que les messages qu'on ne comprend pas. Au-delà, le client reçoit « vois
   * directement avec ton barber » à la place du menu (null). Un clic, une demande claire, une
   * confirmation (`always`) ou un imprévu ont toujours leur vraie réponse.
   */
  private async send(screen: S.Screen, opts: { always?: boolean; appointmentId?: string } = {}): Promise<SendResult | null> {
    await this.save();
    const max = this.ctx.form && !this.formOff ? this.ctx.maxBotMessages.form : this.ctx.maxBotMessages.buttons;
    const capReached = !opts.always && !this.asked && this.state.botMessages >= max - 1;
    const toSend = capReached ? S.capScreen(this.barberLabel) : screen;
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
    if (this.state.anyBarber) return this.teamServices();
    const barber = this.current;
    if (!barber) return [];
    return loadServices(this.ctx.db, [barber.id]);
  }

  private async teamServices(): Promise<S.ServiceInfo[]> {
    return mergeServices(await loadServices(this.ctx.db, this.chairs.map((b) => b.id)));
  }

  /**
   * La prestation telle que ce client va la réserver : sa durée à lui s'il en a une, et les
   * suppléments du RDV qu'il modifie. La liste des prestations, elle, montre les durées publiques.
   */
  private async service(id: string | null): Promise<S.ServiceInfo | null> {
    const barberIds = this.current ? [this.current.id] : this.state.anyBarber ? this.chairs.map((b) => b.id) : [];
    return serviceForClient(this.ctx.db, { serviceId: id, barberIds, clientId: this.ctx.client.id, moving: await this.modifying() });
  }

  /** Fiche du salon telle que la voit ce client (null si rien à montrer). */
  private salonInfo(): string | null {
    const barber = this.current;
    return S.salonInfoText(this.ctx.salon, barber?.status === 'loueur' ? barber.profile : null);
  }

  private claimReviewPs(): Promise<string | null> {
    return claimReviewPs(this.ctx.db, { salon: this.ctx.salon, clientId: this.ctx.client.id, now: this.ctx.now });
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

  /** Tous ses RDV pris sur ce numéro, y compris chez un collègue. */
  private upcoming(): Promise<UpcomingAppointment[]> {
    return listUpcomingAppointments(this.ctx.db, { clientId: this.ctx.client.id, now: this.ctx.now });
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
      barber: this.barber,
      durationMinutes,
      now: this.ctx.now,
      ignoreAppointmentId: this.isModifying() ? this.state.appointmentId : null,
    };
  }

  private linkFlowMessages(appointmentId: string): Promise<void> {
    return linkFlowMessages(this.ctx.db, { clientId: this.ctx.client.id, numberId: this.ctx.number.id, since: this.state.flowStartedAt, appointmentId });
  }

  // -------------------------------------------------------------------------
  // Entrée
  // -------------------------------------------------------------------------

  async handle(content: InboundContent): Promise<void> {
    if (this.ctx.now.getTime() - this.state.lastInboundAt.getTime() > CONVERSATION_RESET_MS) {
      this.go('aucune', { ...EMPTY_FLOW, botMessages: 0 });
      this.restartFlow = true;
    }
    // Le barber du parcours a quitté le salon : on repart du début, sinon plus rien n'est proposé.
    const gone = (id: string | null) => id !== null && !this.byId(id);
    if (gone(this.state.barberId) || gone(this.state.referredFromBarberId)) this.go('aucune', { ...EMPTY_FLOW });
    this.set({ lastInboundAt: this.ctx.now });
    await this.save();
    this.inFlow = this.state.step !== 'aucune' && this.state.step !== 'validation';
    if (content.type === 'text') await this.rememberGreeting(content.text);

    if (content.type === 'text') return this.onText(content.text);
    if (content.type === 'button_reply' || content.type === 'list_reply') return this.onClick(content.id);
    return this.onMedia(content.rawType);
  }

  /** Vocal ou photo (les autres types n'arrivent pas jusqu'ici). */
  private async onMedia(rawType: string): Promise<void> {
    // Sur le numéro habituel d'un barber, hors parcours, c'est peut-être un message perso : silence.
    if (!this.listens) {
      this.ctx.log.info({ type: rawType }, 'Vocal ou photo hors parcours sur un numéro habituel : pas de réponse');
      return;
    }
    const type = rawType === 'audio' ? 'vocal' : 'photo';
    await this.record(type);
    const said = { vocal: this.state.vocalNoticed, photo: this.state.photoNoticed };
    if (said[type]) return;
    const text = type === 'vocal' ? fr.vocalNonLu : fr.photoNonVue(this.current?.firstName ?? fr.equipe.tonBarber);
    await this.resendCurrent({ tag: type, text });
    // Après le renvoi : repartir sur le menu remet le parcours à zéro.
    this.set({ vocalNoticed: said.vocal || type === 'vocal', photoNoticed: said.photo || type === 'photo' });
  }

  private get listens(): boolean {
    return this.ctx.number.dedicated || this.inFlow;
  }

  /** Ce que le bot ne comprend pas, avec l'étape en cours (CLAUDE.md §7). */
  private async record(type: MisunderstoodType, text?: string): Promise<void> {
    if (!this.listens) return;
    await recordMisunderstood(this.ctx.db, {
      clientId: this.ctx.client.id,
      type,
      ...(text ? { text } : {}),
      step: this.state.step,
      now: this.ctx.now,
    });
  }

  // -------------------------------------------------------------------------
  // « SUPPRIMER » : le client efface ses données (les siennes seulement)
  // -------------------------------------------------------------------------

  private async askErase(): Promise<void> {
    const token = newToken();
    this.set({ pendingToken: token });
    await this.send(S.eraseConfirmScreen(token), { always: true });
  }

  private async refuseErase(): Promise<void> {
    this.go('aucune', { ...EMPTY_FLOW });
    await this.send({ key: 'suppression_refusee', content: { type: 'text', body: fr.suppression.refus } }, { always: true });
  }

  private async confirmErase(token: string): Promise<void> {
    // Question remplacée depuis (SUPPRIMER écrit deux fois) : on la repose.
    if (!(await claimToken(this.ctx.db, this.state.id, token))) return this.askErase();
    const report = await eraseClient(this.ctx.db, { waId: this.ctx.client.waId, now: this.ctx.now, apply: true });
    // Sa fiche n'existe plus : envoi direct, puis l'identifiant du message est rendu illisible.
    const result = await this.ctx.sender.send({
      from: this.ctx.number,
      to: this.ctx.client.waId,
      category: 'service',
      messageKey: 'suppression_faite',
      content: { type: 'text', body: fr.suppression.faite(report.cancelled.length > 0) },
    });
    await hideSentMessage(this.ctx.db, result.outboundId);
  }

  /** Le bot reprendra cette salutation dans ses messages libres. */
  private async rememberGreeting(text: string): Promise<void> {
    const greeting = detectGreeting(text);
    if (!greeting || greeting === this.ctx.client.greeting) return;
    this.ctx.client.greeting = greeting;
    await this.ctx.db.update(clients).set({ greeting }).where(eq(clients.id, this.ctx.client.id));
  }

  private async onText(text: string): Promise<void> {
    if (isEraseWord(text)) return this.askErase();
    if (isButtonsWord(text)) {
      await switchToButtons(this.ctx.db, { clientId: this.ctx.client.id, reason: 'demande', now: this.ctx.now });
      return this.showButtons();
    }
    const code = parseReferralCode(text);
    if (code) {
      this.asked = true;
      return this.redeemCode(code);
    }
    if (mentionsLateness(text)) {
      const late = await this.lateCandidate();
      if (late) {
        this.asked = true;
        return this.askLateMinutes(late);
      }
    }
    const manage = manageIntent(text);
    // Avec les boutons, au milieu d'un parcours, « changer » ne vise pas forcément un RDV déjà pris.
    if (manage && (this.ctx.form || !this.inFlow)) {
      this.asked = true;
      return this.manageByForm(manage);
    }
    if (!isOnlyGreeting(text, this.ctx.team.map((b) => b.firstName))) await this.record('texte', text);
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
    this.set({ vocalNoticed: false, photoNoticed: false });
    this.asked = true;
    if ((v = arg(I.supprimerOui)) !== null) return this.confirmErase(v);
    if (id === I.supprimerNon) return this.refuseErase();

    // « Avec qui ? »
    if ((v = arg(I.memeBarber)) !== null || (v = arg(I.barber)) !== null) return this.chooseBarber(v);
    if (id === I.autreBarber) return this.showWho(undefined, { list: true });
    if (id === I.tousBarbers) return this.chooseAnyBarber();
    if (id === I.monRdv) return this.showMyAppointment();

    if (id === I.reserver) return this.showServices(0, 'reserver');
    if (id === I.modifier) return this.startManage('modifier');
    if (id === I.annuler) return this.startManage('annuler');
    if (id === I.autrePrestation) return this.showServices(0);
    if (id === I.autreJour || id === I.changer) return this.backToDays();
    if ((v = arg(I.jourReport)) !== null) return this.chooseReferralDay(v);
    if ((v = arg(I.creneauReport)) !== null) return this.chooseReferralSlot(v);
    if ((v = arg(I.pageReport)) !== null) return this.showReferralPage(v);
    if ((v = arg(I.attenteSeul)) !== null) return this.waitlistForThisBarber(v);
    if (id === I.annulerNonAncien) return this.keepAppointment(null);
    if ((v = arg(I.annulerNon)) !== null) return this.keepAppointment(v);
    if (id === I.infos) return this.showWelcome(undefined, true);
    const booking = [I.prestation, I.pagePrestations, I.jour, I.creneau, I.pageCreneaux, I.oui, I.attenteJour, I.attentePlage, I.attenteBarber, I.jourReport, I.creneauReport, I.pageReport, I.attenteSeul];
    const exact: string[] = [I.autrePrestation, I.autreJour, I.changer, I.attente];
    if (this.needsChoice && (exact.includes(id) || booking.some((prefix) => id.startsWith(prefix)))) return this.showWelcome(P.plusAJour);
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

  /**
   * « Changer » / « Autre jour ». Depuis les créneaux d'un collègue (même numéro), on revient aux
   * jours du barber de départ.
   */
  private async backToDays(): Promise<void> {
    if (this.state.anyBarber) this.set({ barberId: null });
    else await this.leaveReferral();
    return this.showDays();
  }

  private async leaveReferral(): Promise<void> {
    const origin = this.byId(this.state.referredFromBarberId);
    const colleague = this.current;
    // Arrivé avec un code sur le numéro du collègue : on reste chez lui.
    if (!origin || !colleague || colleague.id === this.ctx.number.barberId) return;
    const name = (await this.service(this.state.serviceId))?.name;
    const [same] = name ? await candidatesFor(this.ctx.db, [origin], name) : [];
    this.set({ barberId: origin.id, referredFromBarberId: null, serviceId: same?.service.id ?? null });
  }

  /** Un clic qui n'a plus de sens dans l'état actuel. */
  private async lostContext(): Promise<void> {
    if (this.isModifying()) return this.showServices(0, 'modifier', P.plusAJour);
    return this.showWelcome(P.plusAJour);
  }

  // -------------------------------------------------------------------------
  // Réserver
  // -------------------------------------------------------------------------

  /** Le menu à boutons, même si le formulaire est activé. */
  async showButtons(): Promise<void> {
    this.formOff = true;
    this.asked = true;
    return this.showWelcome();
  }

  /**
   * Envoie le formulaire, déjà rempli avec `state`. Renvoie false s'il faut passer par les boutons :
   * salon ou client sans formulaire, formulaire en panne, ou refusé par Meta à l'instant.
   */
  private async sendForm(state: Partial<FormState>, message: { body: string; button: string }, prefix?: S.Prefix): Promise<boolean> {
    const { form, client, number, now, db } = this.ctx;
    if (!form || this.formOff) return false;
    const session = { numberId: number.id, clientId: client.id, state: { ...EMPTY_FORM, ...state }, now };
    if (form.blocked) {
      this.formOff = true;
      await createFormSession(db, { ...session, fallback: form.blocked });
      return false;
    }
    const withRgpd = client.rgpdNoticeSentAt === null;
    const { id, token } = await createFormSession(db, session);
    const intro = prefix?.tag === 'relance' ? fr.formulaire.relance : prefix?.text;
    const result = await this.send({
      key: `formulaire${prefix ? `+${prefix.tag}` : ''}${withRgpd ? '+info_rgpd' : ''}`,
      content: {
        type: 'flow',
        body: [intro, message.body, withRgpd ? `\n${fr.infoRgpd()}` : null].filter((l) => l != null).join('\n'),
        footer: fr.formulaire.secours,
        buttonLabel: message.button,
        flowId: form.flowId,
        token,
      },
    });
    // Plafond atteint, ou réponse déjà partie avant un redémarrage : ce jeton n'est chez personne.
    if (!result || (result.ok && result.duplicate)) {
      await db.delete(flowSessions).where(eq(flowSessions.id, id));
      return true;
    }
    const refused = !result.ok && result.error.includes(META_REFUSAL);
    await db
      .update(flowSessions)
      .set({ outboundMessageId: result.outboundId, ...(refused ? { fallbackAt: now, fallbackReason: 'refus' as const } : {}) })
      .where(eq(flowSessions.id, id));
    if (refused) {
      this.formOff = true;
      await switchToButtons(db, { clientId: client.id, reason: 'refus', now });
      return false;
    }
    if (withRgpd && result.ok && !result.simulated) {
      await db.update(clients).set({ rgpdNoticeSentAt: new Date() }).where(eq(clients.id, client.id));
    }
    return true;
  }

  /** « Annuler », « déplacer mon rdv » écrits par le client. */
  private async manageByForm(intent: 'modifier' | 'annuler'): Promise<void> {
    if (!this.ctx.form || this.formOff) return this.startManage(intent);
    const upcoming = await this.upcoming();
    if (upcoming.length !== 1) return this.showWelcome(upcoming.length === 0 ? P.aucunRdv : undefined);
    this.go('menu', { ...EMPTY_FLOW });
    const t = fr.formulaire;
    const sent =
      intent === 'annuler'
        ? await this.sendForm({ intent, open: 'ANNULER', appointmentId: upcoming[0]!.id }, { body: t.messageAnnuler, button: t.boutonAnnuler })
        : await this.sendForm({ intent, open: 'HORAIRE', appointmentId: upcoming[0]!.id }, { body: t.messageDeplacer, button: t.boutonDeplacer });
    if (!sent) return this.startManage(intent);
  }

  /** Le 1er message : salutation et bouton. S'il a un RDV, on le lui rappelle. */
  private async welcomeByForm(prefix?: S.Prefix): Promise<boolean> {
    if (!this.ctx.form || this.formOff) return false;
    const upcoming = await this.upcoming();
    const t = fr.formulaire;
    const greeting = this.ctx.client.greeting ?? undefined;
    const [next] = upcoming;
    if (!next) return this.sendForm({ open: 'ACCUEIL' }, { body: prefix ? t.accroche : t.message(greeting), button: t.bouton }, prefix);
    const known = upcoming.length === 1 ? fr.dejaUnRdv(next.startsAt) : fr.dejaDesRdv(upcoming.length, next.startsAt);
    return this.sendForm(
      { open: 'ACCUEIL' },
      { body: [prefix ? null : t.messageRdv(greeting), known, t.pourGerer].filter(Boolean).join('\n'), button: t.boutonRdv },
      prefix,
    );
  }

  /** 1er message, ou (infoMode) la fiche du salon suivie du même menu, dans le même message. */
  private async showWelcome(prefix?: S.Prefix, infoMode = false): Promise<void> {
    if (!infoMode) {
      this.go('menu', { ...EMPTY_FLOW });
      if (await this.welcomeByForm(prefix)) return;
    }
    if (this.salonNumber) return this.showWho(prefix, { infoMode });
    this.go('menu', { ...EMPTY_FLOW });
    return this.showBarberWelcome(prefix, infoMode);
  }

  /** Le 1er message d'un barber : ses prestations. */
  private async showBarberWelcome(prefix?: S.Prefix, infoMode = false): Promise<void> {
    const [list, upcoming, late] = await Promise.all([this.activeServices(), this.upcoming(), this.lateCandidate()]);
    const salonInfo = this.salonInfo();
    const showsInfo = infoMode && salonInfo !== null;
    const withRgpd = this.ctx.client.rgpdNoticeSentAt === null && !showsInfo;
    const screen = S.welcomeScreen({
      barberName: this.barberLabel,
      services: list,
      upcoming,
      withRgpd,
      salonInfo,
      infoMode: showsInfo,
      lateRow: late !== null && !late.reported,
      greeting: this.ctx.client.greeting,
      prefix,
    });
    await this.sendWithRgpd(screen, withRgpd);
  }

  private async sendWithRgpd(screen: S.Screen, withRgpd: boolean, opts: { appointmentId?: string } = {}): Promise<void> {
    const result = await this.send(screen, opts);
    // En simulation, la phrase RGPD n'a pas vraiment été reçue : on ne la marque pas comme envoyée.
    if (withRgpd && result?.ok && !result.simulated) {
      await this.ctx.db.update(clients).set({ rgpdNoticeSentAt: new Date() }).where(eq(clients.id, this.ctx.client.id));
    }
  }

  // -------------------------------------------------------------------------
  // Numéro du salon : « Avec qui ? »
  // -------------------------------------------------------------------------

  /** Le barber de son dernier RDV au salon (annulés exclus), parmi ceux de ce numéro. */
  private async lastBarber(chairs: TeamBarber[]): Promise<TeamBarber | null> {
    const rows = await this.ctx.db
      .select({ barberId: appointments.barberId })
      .from(appointments)
      .where(and(eq(appointments.clientId, this.ctx.client.id), ne(appointments.status, 'annule')))
      .orderBy(desc(appointments.createdAt))
      .limit(5);
    for (const r of rows) {
      const found = chairs.find((b) => b.id === r.barberId);
      if (found) return found;
    }
    return null;
  }

  private async showWho(prefix?: S.Prefix, opts: { infoMode?: boolean; list?: boolean } = {}): Promise<void> {
    this.go('menu', { ...EMPTY_FLOW });
    const offered = await loadServices(this.ctx.db, this.chairs.map((b) => b.id));
    const chairs = this.chairs.filter((b) => offered.some((s) => s.barberId === b.id));
    // Un seul barber : pas de question à poser.
    if (chairs.length <= 1) {
      this.set({ barberId: chairs[0]?.id ?? null });
      return this.showBarberWelcome(prefix, opts.infoMode);
    }

    const salonInfo = this.salonInfo();
    const infoMode = opts.infoMode === true && salonInfo !== null;
    const [upcoming, late, absences, usual] = await Promise.all([
      this.upcoming(),
      this.lateCandidate(),
      findAbsences(this.ctx.db, chairs.map((b) => b.id), parisDate(this.ctx.now)),
      this.lastBarber(chairs),
    ]);
    const choice = (b: TeamBarber) => ({ id: b.id, name: b.firstName, absent: absences.allDay.has(b.id) });
    const withRgpd = this.ctx.client.rgpdNoticeSentAt === null && !infoMode;
    const intro = infoMode ? `${salonInfo}\n` : fr.bonjour(this.ctx.salon.name, this.ctx.client.greeting ?? undefined);
    const hasSalonInfo = !infoMode && salonInfo !== null;

    const screen =
      usual && !opts.list && !infoMode
        ? S.usualBarberScreen({ intro, usual: choice(usual), upcoming, hasSalonInfo, withRgpd, prefix })
        : S.barberListScreen({
            intro,
            barbers: chairs.map(choice),
            upcoming,
            lateRow: late !== null && !late.reported,
            infoRow: hasSalonInfo,
            withRgpd,
            prefix,
          });
    await this.sendWithRgpd(screen, withRgpd);
  }

  private async chooseBarber(barberId: string): Promise<void> {
    const barber = this.salonNumber ? this.chairs.find((b) => b.id === barberId) : null;
    if (!barber) return this.showWelcome(P.plusAJour);
    this.set({ ...EMPTY_FLOW, barberId: barber.id });
    return this.showServices(0, 'reserver', { tag: 'avec', text: fr.equipe.avec(barber.firstName) });
  }

  private async chooseAnyBarber(): Promise<void> {
    if (!this.salonNumber) return this.showWelcome(P.plusAJour);
    this.set({ ...EMPTY_FLOW, anyBarber: true });
    return this.showServices(0, 'reserver');
  }

  private async showMyAppointment(): Promise<void> {
    const [upcoming, late] = await Promise.all([this.upcoming(), this.lateCandidate()]);
    if (upcoming.length === 0) return this.showWelcome(P.aucunRdv);
    await this.send(
      S.myAppointmentScreen({ upcoming, lateRow: late !== null && !late.reported, infoRow: this.salonInfo() !== null }),
    );
  }

  // -------------------------------------------------------------------------
  // Prestations, jours, créneaux
  // -------------------------------------------------------------------------

  private async showServices(page: number, forcedIntent?: Intent, prefix?: S.Prefix): Promise<void> {
    if (this.needsChoice) return this.showWelcome(prefix);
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

    let days;
    let fullDays: string[] = [];
    let referralDays: { date: string; complet: string; collegues: string[] }[] = [];
    if (this.state.anyBarber) {
      this.set({ barberId: null });
      const candidates = await candidatesFor(this.ctx.db, this.chairs, service.name, this.ctx.client.id);
      days = await findTeamDays(this.ctx.db, candidates, this.ctx.now);
      fullDays = await findTeamFullDays(this.ctx.db, candidates, this.ctx.now);
    } else {
      days = await findBookableDays(this.ctx.db, this.query(service.durationMinutes));
      // La liste d'attente et le report n'ont de sens que pour une nouvelle réservation.
      if (!modifying) {
        fullDays = await findFullDays(this.ctx.db, this.query(service.durationMinutes));
        referralDays = await this.referralDays(service, fullDays);
      }
    }
    this.go('jour', { day: null, page: 0, slotStartsAt: null, pendingToken: null });
    await this.send(
      S.daysScreen({
        service,
        days,
        today: parisDate(this.ctx.now),
        modifying,
        waitlist: fullDays.length > 0,
        referralDays,
        prefix,
      }),
    );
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

  /** « Peu importe » : les créneaux de tous les barbers qui font cette prestation. */
  private async teamSlots(service: S.ServiceInfo, date: string): Promise<TeamSlot[]> {
    const candidates = await candidatesFor(this.ctx.db, this.chairs, service.name, this.ctx.client.id);
    return findTeamSlots(this.ctx.db, candidates, date, this.ctx.now);
  }

  private async showSlots(service: S.ServiceInfo, date: string, page: number, prefix?: S.Prefix): Promise<void> {
    if (this.state.anyBarber) this.set({ barberId: null });
    const team = this.state.anyBarber ? await this.teamSlots(service, date) : null;
    const details = team ?? (await findDaySlotDetails(this.ctx.db, this.query(service.durationMinutes), date));
    const slots = details.map((s) => s.start);
    if (slots.length === 0) {
      // Devenu complet : un collègue a peut-être de la place.
      if (!team && (await this.referralDays(service, [date])).length > 0) return this.showReferral(date, 0, prefix);
      return this.showDays(prefix ?? P.jourPlein);
    }
    const describe = team
      ? (start: Date) => {
          const s = team.find((t) => t.start.getTime() === start.getTime())!;
          return fr.report.avecPrix(s.barber.firstName, s.service.priceCents);
        }
      : undefined;
    const suggested = suggestSlots(details, S.SLOTS_FIRST_PAGE);
    const screen = S.slotsScreen({ service, date, slots, suggested, page, describe, prefix });
    this.go('creneau', { day: date, page: screen.page, slotStartsAt: null, pendingToken: null });
    await this.send(screen);
  }

  private async chooseSlot(iso: string): Promise<void> {
    const start = new Date(iso);
    if (Number.isNaN(start.getTime())) return this.resendCurrent(P.plusAJour);
    if (this.state.anyBarber) this.set({ barberId: null });
    let service = await this.service(this.state.serviceId);
    if (!service) return this.lostContext();
    const modifying = await this.modifying();
    if (this.isModifying() && !modifying) return this.showWelcome(P.rdvIntrouvable);

    if (this.state.anyBarber) {
      // On attribue le créneau à un barber libre.
      const slot = (await this.teamSlots(service, parisDate(start))).find((s) => s.start.getTime() === start.getTime());
      if (!slot) return this.showSlots(service, parisDate(start), 0, P.creneauPris);
      service = slot.service;
      this.set({ barberId: slot.barber.id, serviceId: slot.service.id });
    } else if (!(await isSlotAvailable(this.ctx.db, this.query(service.durationMinutes), start))) {
      return this.showSlots(service, parisDate(start), 0, P.creneauPris);
    }
    const token = newToken();
    this.go('recap', { day: parisDate(start), slotStartsAt: start, pendingToken: token });
    await this.send(S.recapScreen({ start, service, token, oldStart: modifying?.startsAt, barberName: this.recapName() }));
  }

  /** Le récap nomme le barber quand ce n'est pas évident : numéro de salon, ou chez un collègue. */
  private recapName(): string | null {
    const barber = this.current;
    if (!barber) return null;
    return this.salonNumber || barber.id !== this.ctx.number.barberId || this.state.referredFromBarberId
      ? barber.firstName
      : null;
  }

  private async resendRecap(prefix: S.Prefix): Promise<void> {
    const service = await this.service(this.state.serviceId);
    const start = this.state.slotStartsAt;
    const token = this.state.pendingToken;
    if (!service || !start || !token) return this.showWelcome(prefix);
    const modifying = await this.modifying();
    if (this.isModifying() && !modifying) return this.showWelcome(P.rdvIntrouvable);
    if (!this.current || !(await isSlotAvailable(this.ctx.db, this.query(service.durationMinutes), start))) {
      return this.showSlots(service, parisDate(start), 0, P.creneauPris);
    }
    this.go('recap');
    await this.send(S.recapScreen({ start, service, token, oldStart: modifying?.startsAt, barberName: this.recapName(), prefix }));
  }

  /** Clic sur « Oui » : on prend le code, on revérifie, on écrit le RDV. */
  private async confirmBooking(token: string): Promise<void> {
    const previousDone = this.state.doneToken;
    if (!(await claimToken(this.ctx.db, this.state.id, token))) return this.staleClick(token);
    // Déjà écrit en base par claimToken : on aligne juste la copie en mémoire.
    Object.assign(this.state, { step: 'validation', pendingToken: null, doneToken: token });

    const service = await this.service(this.state.serviceId);
    const start = this.state.slotStartsAt;
    const barber = this.current;
    if (!service || !start || !barber) {
      this.set({ doneToken: previousDone });
      return this.showWelcome(P.plusAJour);
    }
    const modifying = await this.modifying();
    if (this.isModifying() && !modifying) return this.showWelcome(P.rdvIntrouvable);

    const choice = { serviceId: service.id, startsAt: start, durationMinutes: service.durationMinutes, priceCents: service.priceCents };
    const origin = modifying ? null : this.byId(this.state.referredFromBarberId);
    let result: WriteResult;
    if (
      (origin && !(await this.referralStillOk(origin, barber, parisDate(start)))) ||
      !(await isSlotAvailable(this.ctx.db, this.query(service.durationMinutes), start))
    ) {
      result = { ok: false, reason: 'pris' };
    } else if (modifying) {
      result = await rescheduleAppointment(this.ctx.db, { ...choice, appointmentId: modifying.id, clientId: this.ctx.client.id, now: this.ctx.now });
    } else {
      result = await createAppointment(this.ctx.db, {
        ...choice,
        barberId: barber.id,
        clientId: this.ctx.client.id,
        ...(origin ? { source: 'report_collegue' as const, referredFromBarberId: origin.id } : {}),
      });
    }

    if (!result.ok) {
      this.set({ doneToken: previousDone });
      if (result.reason === 'introuvable') return this.showWelcome(P.rdvIntrouvable);
      this.ctx.log.info('Créneau pris entre le récap et le « Oui » : on repropose les créneaux');
      // Chez un collègue depuis ce numéro : on revient aux créneaux des collègues.
      if (origin && barber.id !== this.ctx.number.barberId) {
        await this.leaveReferral();
        const same = await this.service(this.state.serviceId);
        if (same) return this.showSlots(same, parisDate(start), 0, P.creneauPris);
        return this.showWelcome(P.creneauPris);
      }
      return this.showSlots(service, parisDate(start), 0, P.creneauPris);
    }

    await this.linkFlowMessages(result.appointmentId);
    // Rappel, message du matin, honoré : planifiés (déplacement : de nouvelles tâches, les anciennes sont ignorées).
    await planAppointmentJobs(this.ctx.db, { appointmentId: result.appointmentId, now: this.ctx.now });
    // L'ancien créneau d'un RDV déplacé se libère : liste d'attente.
    if (modifying) {
      await enqueueFreedSlot(
        this.ctx.db,
        { barberId: modifying.barberId, startsAt: modifying.startsAt, eventId: `${modifying.id}:r${this.ctx.now.getTime()}`, excludeClientId: this.ctx.client.id },
        this.ctx.now,
      );
    }
    // PS avis Google : seulement pour un nouveau RDV, pas pour une modification.
    const reviewUrl = modifying ? null : await this.claimReviewPs();
    await this.send(
      S.confirmationScreen({
        kind: modifying ? 'modifie' : 'cree',
        barberName: barber.firstName,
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
  // Report vers un collègue (le barber est complet)
  // -------------------------------------------------------------------------

  /** Le barber qui peut envoyer chez un collègue : jamais de report en chaîne, ni avec « Peu importe ». */
  private referralOrigin(): TeamBarber | null {
    const barber = this.current;
    if (!barber || this.state.anyBarber || this.state.referredFromBarberId || this.isModifying()) return null;
    return sendsReferral(barber) ? barber : null;
  }

  private async colleagueOptions(origin: TeamBarber, serviceName: string, date: string): Promise<ColleagueOption[]> {
    return findColleagueOptions(this.ctx.db, { origin, team: this.ctx.team, serviceName, date, now: this.ctx.now, clientId: this.ctx.client.id });
  }

  /** Parmi les jours complets, ceux où un collègue a de la place. */
  private async referralDays(service: S.ServiceInfo, fullDays: string[]) {
    const origin = this.referralOrigin();
    const out: { date: string; complet: string; collegues: string[] }[] = [];
    if (!origin) return out;
    // Un jour après l'autre (pooler Supabase), et pas plus qu'une liste ne peut en montrer.
    for (const date of fullDays) {
      if (out.length >= 8) break;
      const options = await this.colleagueOptions(origin, service.name, date);
      if (options.length > 0) out.push({ date, complet: origin.firstName, collegues: options.map((o) => o.barber.firstName) });
    }
    return out;
  }

  private async chooseReferralDay(date: string): Promise<void> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return this.resendCurrent(P.plusAJour);
    return this.showReferral(date, 0);
  }

  private async showReferralPage(arg: string): Promise<void> {
    const [date, page] = arg.split(':');
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return this.resendCurrent(P.plusAJour);
    return this.showReferral(date, Number(page) || 0);
  }

  private async showReferral(date: string, page: number, prefix?: S.Prefix): Promise<void> {
    const service = await this.service(this.state.serviceId);
    if (!service) return this.lostContext();
    const origin = this.referralOrigin();
    if (!origin) return this.showDays(prefix ?? P.plusAJour);
    // Une place s'est libérée chez lui entre-temps : on la propose.
    if ((await findDaySlots(this.ctx.db, this.query(service.durationMinutes), date)).length > 0) {
      return this.showSlots(service, date, 0, prefix);
    }
    const options = await this.colleagueOptions(origin, service.name, date);
    if (options.length === 0) return this.showDays(prefix ?? P.jourPlein);
    const screen = S.referralScreen({
      date,
      fullBarberName: origin.firstName,
      colleagues: options.map((o) => {
        const suggested = suggestSlots(o.details, S.referralPageSize(options.length));
        return { id: o.barber.id, name: o.barber.firstName, priceCents: o.service.priceCents, slots: o.slots, suggested };
      }),
      page,
      prefix,
    });
    this.go('creneau', { day: date, page: screen.page, slotStartsAt: null, pendingToken: null });
    await this.send(screen);
  }

  /** « rh:<barber>:<instant> » : disponibilité revérifiée, puis récap ici ou lien vers le collègue. */
  private async chooseReferralSlot(arg: string): Promise<void> {
    const cut = arg.indexOf(':');
    const barberId = arg.slice(0, cut);
    const start = new Date(arg.slice(cut + 1));
    if (cut < 0 || Number.isNaN(start.getTime())) return this.resendCurrent(P.plusAJour);
    const service = await this.service(this.state.serviceId);
    if (!service) return this.lostContext();
    const origin = this.referralOrigin();
    if (!origin) return this.showDays(P.plusAJour);

    const date = parisDate(start);
    const option = (await this.colleagueOptions(origin, service.name, date)).find((o) => o.barber.id === barberId);
    if (!option || !option.slots.some((s) => s.getTime() === start.getTime())) {
      return this.showReferral(date, 0, P.creneauPris);
    }
    const { barber, service: theirs } = option;

    // Il a son propre numéro (et il n'est pas sur ce numéro de salon) : le client lui écrit.
    if (!onSameNumber(barber, this.ctx.number)) {
      const url = await referralUrl(
        this.ctx.db,
        { number: barber.number!, barberId: barber.id, originBarberId: origin.id, serviceId: theirs.id, startsAt: start },
        this.ctx.now,
      );
      await this.send(S.referralLinkScreen({ barberName: barber.firstName, start, url }));
      return;
    }

    const token = newToken();
    this.go('recap', {
      barberId: barber.id,
      referredFromBarberId: origin.id,
      serviceId: theirs.id,
      day: date,
      slotStartsAt: start,
      pendingToken: token,
    });
    await this.send(S.recapScreen({ start, service: theirs, token, barberName: barber.firstName }));
  }

  /** Au « Oui » : le report est-il toujours permis, et le collègue toujours là ? */
  private async referralStillOk(origin: TeamBarber, colleague: TeamBarber, date: string): Promise<boolean> {
    // Arrivé par un code : il a pu choisir un autre jour chez ce barber, ses créneaux suffisent.
    if (colleague.id === this.ctx.number.barberId) return canRefer(origin, colleague);
    return referralStillOk(this.ctx.db, origin, colleague, date);
  }

  /** « RDV-7F3K » envoyé sur le numéro du collègue : directement le récap du créneau choisi. */
  private async redeemCode(code: string): Promise<void> {
    const found = await claimReferralCode(this.ctx.db, { code, whatsappNumberId: this.ctx.number.id, now: this.ctx.now });
    const invalid = { tag: 'code_invalide', text: fr.report.codeInvalide };
    const barber = this.byId(found?.barberId ?? null);
    const origin = this.byId(found?.originBarberId ?? null);
    if (!found || !barber || !origin || !canRefer(origin, barber)) return this.showWelcome(invalid);

    this.go('jour', { ...EMPTY_FLOW, intent: 'reserver', barberId: barber.id, referredFromBarberId: origin.id });
    const service = await this.service(found.serviceId);
    if (!service) return this.showWelcome(invalid);
    this.set({ serviceId: service.id });

    const date = parisDate(found.startsAt);
    const absent = (await findAbsences(this.ctx.db, [barber.id], date)).any.has(barber.id);
    if (absent || !(await isSlotAvailable(this.ctx.db, this.query(service.durationMinutes), found.startsAt))) {
      return this.showSlots(service, date, 0, P.creneauPris);
    }
    const token = newToken();
    this.go('recap', { day: date, slotStartsAt: found.startsAt, pendingToken: token });
    const withRgpd = this.ctx.client.rgpdNoticeSentAt === null;
    const screen = S.recapScreen({
      start: found.startsAt,
      service,
      token,
      barberName: barber.firstName,
      // C'est le premier message qu'il reçoit de ce numéro : salutation et information RGPD.
      prefix: {
        tag: withRgpd ? 'code+info_rgpd' : 'code',
        text: [fr.bonjour(barber.firstName, this.ctx.client.greeting ?? undefined), withRgpd ? fr.infoRgpd() : null]
          .filter(Boolean)
          .join('\n'),
      },
    });
    await this.sendWithRgpd(screen, withRgpd);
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
    const withBarber = this.salonNumber || upcoming.some((a) => a.barberId !== this.ctx.number.barberId);
    await this.send(S.chooseAppointmentScreen(upcoming, intent, prefix, withBarber));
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
    // On reste chez le barber de ce RDV, même pris chez un collègue.
    this.set({ ...EMPTY_FLOW, intent: 'modifier', appointmentId: appt.id, barberId: appt.barberId });
    const service = await this.service(appt.serviceId);
    this.set({ serviceId: service?.id ?? null });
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
      { barberId: appt.barberId, startsAt: appt.startsAt, eventId: `${appt.id}:c`, excludeClientId: this.ctx.client.id },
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
      S.cancelledScreen(a),
      { always: true, appointmentId: a.id },
    );
    this.finishFlow(newToken());
  }

  // -------------------------------------------------------------------------
  // Retard du client
  // -------------------------------------------------------------------------

  private lateCandidate(): Promise<LateCandidate | null> {
    return findLateCandidate(this.ctx.db, { clientId: this.ctx.client.id, now: this.ctx.now });
  }

  /** Demande « t'as combien de retard ? », sans toucher à l'étape du parcours en cours. */
  private async askLateMinutes(late: LateCandidate): Promise<void> {
    if (late.reported) {
      await this.send(S.lateTextScreen('dejaNote'), { appointmentId: late.id });
      return;
    }
    const t = fr.formulaire;
    if (await this.sendForm({ intent: 'retard', open: 'RETARD' }, { body: t.messageRetard, button: t.boutonRetard })) return;
    // Son tout premier message peut être « j'ai du retard » (RDV saisi à la main par le barber).
    const withRgpd = this.ctx.client.rgpdNoticeSentAt === null;
    const notice = withRgpd ? fr.infoRgpd() : null;
    await this.sendWithRgpd(S.lateMinutesScreen(late, notice), withRgpd, { appointmentId: late.id });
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
        return this.imprevuOtherDay(a);
      case 'n':
        await this.send({ key: 'imprevu_refus', content: { type: 'text', body: fr.imprevu.pasDeSouci } }, linked);
        this.go('aucune', { ...EMPTY_FLOW });
        return;
      default:
        return this.lostContext();
    }
  }

  private async imprevuOtherDay(a: { barberId: string; serviceId: string | null }, prefix?: S.Prefix): Promise<void> {
    if (this.ctx.form && !this.formOff) {
      this.go('menu', { ...EMPTY_FLOW });
      const t = fr.formulaire;
      if (await this.sendForm(prefilledForm(a), { body: t.messageDeplacer, button: t.bouton }, prefix)) return;
    }
    this.set({ ...EMPTY_FLOW, intent: 'reserver', barberId: a.barberId });
    const service = await this.service(a.serviceId);
    if (!service) return this.showServices(0, 'reserver', prefix);
    this.set({ serviceId: service.id });
    return this.showDays(prefix);
  }

  /** « Prendre avec Yanis » : récap d'abord. Le RDV n'est écrit qu'au « Oui », comme partout. */
  private async imprevuRecap(a: { id: string; barberId: string; serviceId: string | null }, prefix?: S.Prefix): Promise<void> {
    const slot = await findColleagueSlot(this.ctx.db, { appointmentId: a.id, now: this.ctx.now });
    if (!slot) return this.imprevuOtherDay(a, { tag: 'plus_de_collegue', text: fr.imprevu.plusDePlace });
    const token = newToken();
    this.go('menu', { ...EMPTY_FLOW, pendingToken: token, barberId: a.barberId });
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
        ? await createAppointment(this.ctx.db, { ...slot, clientId: this.ctx.client.id, source: 'report_collegue', referredFromBarberId: a.barberId })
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
    let full: string[];
    if (this.state.anyBarber) {
      this.set({ barberId: null });
      const candidates = await candidatesFor(this.ctx.db, this.chairs, service.name, this.ctx.client.id);
      full = await findTeamFullDays(this.ctx.db, candidates, this.ctx.now);
    } else {
      full = await findFullDays(this.ctx.db, this.query(service.durationMinutes));
    }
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

  /** « Préviens-moi si Luffy se libère » (depuis les créneaux des collègues) : ce barber seulement. */
  private async waitlistForThisBarber(date: string): Promise<void> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return this.resendCurrent(P.plusAJour);
    if (!(await this.service(this.state.serviceId))) return this.lostContext();
    this.go('jour');
    await this.send(S.waitlistPlageScreen(date, true));
  }

  /** Faut-il demander « ce barber seulement, ou peu importe » ? Seulement si le report est activé et qu'un collègue reçoit. */
  private canChooseAnyBarber(): boolean {
    const barber = this.barber;
    return sendsReferral(barber) && this.ctx.team.some((b) => b.id !== barber.id && receivesReferral(b));
  }

  private async chooseWaitlistPlage(arg: string): Promise<void> {
    const [date, key] = arg.split(':');
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !key || !isPlageKey(key)) return this.resendCurrent(P.plusAJour);
    if (this.state.anyBarber) return this.registerWaitlist(date, key, true);
    if (this.canChooseAnyBarber()) {
      this.go('jour');
      await this.send(S.waitlistBarberScreen(date, key, this.barber.firstName));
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
    if (!service) return this.lostContext();
    const { from, to } = plageRange(date, key);
    const entry = await registerEntry(this.ctx.db, {
      clientId: this.ctx.client.id,
      salonId: this.ctx.salon.id,
      barberId: anyBarber ? null : this.barber.id,
      serviceId: service.id,
      from,
      to,
      now: this.ctx.now,
    });
    if (!entry) return this.showWaitlistDays(P.plageFinie);
    const text = entry.created ? fr.attenteNotee(date, fr.plages[key], anyBarber ? null : this.barber.firstName) : fr.attenteDejaNotee;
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
