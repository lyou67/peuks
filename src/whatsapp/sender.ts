/**
 * LA porte de sortie de tous les messages WhatsApp de Peuks.
 *
 * - `send` : réponse à un message que le client vient d'envoyer (parcours de réservation).
 *   Toujours un message libre, jamais plafonnée.
 * - `smartSend` : tout le reste (rappels, retards, places libérées, imprévu, messages au barber).
 *   1. le numéro perso d'un barber n'est jamais traité comme un client ;
 *   2. fenêtre de 24 h du couple (numéro Peuks, contact) ouverte → message libre ; fermée → modèle ;
 *   3. plafonds : modèles payants par RDV et par type (rappel, message de 10h, alertes de retard),
 *      offres par créneau libéré (l'imprévu passe toujours) ;
 *   4. idempotence : la clé d'envoi `sendKey` est unique en base, un 2e envoi est refusé.
 *
 * Chaque envoi laisse une ligne dans outbound_messages (même en cas d'échec) : numéro, client ou
 * barber, RDV, raison, type (libre ou modèle), catégorie, statut. Le texte n'est PAS stocké (RGPD).
 * En simulation (WHATSAPP_DRY_RUN=true), rien ne part : le message s'affiche dans le terminal.
 */
import { and, eq, ne, sql } from 'drizzle-orm';
import { systemClock, type Clock } from '../clock.js';
import type { Db } from '../db/client.js';
import { barberWindows, clients, managerWindows, outboundMessages } from '../db/schema.js';
import { findBarberByPersonalPhone, findManagerByPhone } from './contacts.js';
import { GraphApiError, type GraphApi } from './graph-api.js';
import { buildPayload, type FreeContent, type OutboundContent } from './payloads.js';
import { freeContent, templateContent, type TemplateMessage } from './templates.js';
import { capReason, chooseMode, isCappedPurpose, isWindowOpen, type CapLimits, type Purpose, type SendMode } from './window.js';

/** Début du message d'erreur d'un envoi que Meta a refusé (et non d'une panne réseau). */
export const META_REFUSAL = '[refus Meta ';

export type MessageCategory = 'service' | 'utility' | 'marketing';
export type { Purpose } from './window.js';

/** Valeurs par défaut des plafonds (CLAUDE.md §6). */
export const DEFAULT_LIMITS: CapLimits = {
  maxTemplatesPerBooking: { rappel: 1, confirmation_matin: 1, alerte_retard: 2 },
  maxOffersPerFreedSlot: 6,
};

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type OutboundInsert = typeof outboundMessages.$inferInsert;

// ---------------------------------------------------------------------------
// Réponse dans la conversation
// ---------------------------------------------------------------------------

export interface SendRequest {
  /** Notre numéro WhatsApp (ligne de whatsapp_numbers). */
  from: { id: string; phoneNumberId: string };
  /** wa_id du client. */
  to: string;
  clientId?: string | null;
  appointmentId?: string | null;
  category: MessageCategory;
  /** Clé du texte dans src/messages/fr.ts, enregistrée à la place du contenu (RGPD). */
  messageKey: string;
  content: OutboundContent;
  /** Clé d'idempotence (ex. « reply:<wamid reçu>:0 ») : un traitement rejoué ne renvoie rien. */
  sendKey?: string;
}

export type SendResult =
  | { ok: true; simulated: boolean; wamid: string | null; outboundId: string | null; duplicate?: boolean }
  | { ok: false; outboundId: string; error: string };

// ---------------------------------------------------------------------------
// Envoi intelligent
// ---------------------------------------------------------------------------

export type Recipient =
  | { kind: 'client'; clientId: string; waId: string }
  | { kind: 'barber'; barberId: string; waId: string }
  | { kind: 'gerant'; salonId: string; waId: string };

export interface SmartSendRequest {
  from: { id: string; phoneNumberId: string };
  to: Recipient;
  purpose: Purpose;
  /** Clé d'idempotence, stable d'une tentative à l'autre (ex. « rappel:<rdv> »). */
  sendKey: string;
  appointmentId?: string | null;
  /** Pour une place libérée : « barberId@début du créneau » (3 offres max par créneau). */
  freedSlotKey?: string | null;
  /** Modèle Meta + sa version message libre (même texte, mêmes boutons). */
  template?: TemplateMessage | null;
  /** Message libre propre (sinon : la version libre du modèle). */
  free?: { key: string; content: FreeContent } | null;
}

export type SkipReason = 'pas_un_client' | 'fenetre_fermee' | 'plafond_modeles' | 'plafond_offres';

export type SmartSendResult =
  | { outcome: 'envoye'; mode: SendMode; simulated: boolean; wamid: string; outboundId: string }
  | { outcome: 'deja_envoye'; outboundId: string | null }
  | { outcome: 'non_envoye'; reason: SkipReason }
  | { outcome: 'echec'; mode: SendMode; outboundId: string; error: string };

export interface SenderLog {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface Sender {
  send(req: SendRequest): Promise<SendResult>;
  smartSend(req: SmartSendRequest): Promise<SmartSendResult>;
}

export interface SenderOptions {
  clock?: Clock;
  limits?: { maxTemplatesPerBooking?: Partial<CapLimits['maxTemplatesPerBooking']>; maxOffersPerFreedSlot?: number };
  log?: SenderLog;
}

/** La base ne distingue pas le bouton « lien » ni le formulaire des autres messages à boutons. */
const recordedType = (c: OutboundContent) => (c.type === 'cta_url' || c.type === 'flow' ? 'buttons' : c.type);

const silentLog: SenderLog = { info() {}, error() {} };

export function createSender(db: Db, api: GraphApi, opts: SenderOptions = {}): Sender {
  const clock = opts.clock ?? systemClock;
  const limits: CapLimits = {
    maxTemplatesPerBooking: { ...DEFAULT_LIMITS.maxTemplatesPerBooking, ...opts.limits?.maxTemplatesPerBooking },
    maxOffersPerFreedSlot: opts.limits?.maxOffersPerFreedSlot ?? DEFAULT_LIMITS.maxOffersPerFreedSlot,
  };
  const log = opts.log ?? silentLog;

  /**
   * Réserve la ligne outbound_messages (en transaction). Renvoie :
   * - { id } : à envoyer ;
   * - { duplicate } : cette clé d'envoi a déjà servi ;
   * - { blocked } : le contrôle `guard` refuse (plafond).
   * `lockKey` sérialise les envois d'un même RDV / créneau : deux tâches simultanées ne peuvent
   * pas dépasser le plafond ensemble.
   */
  async function reserve(
    values: OutboundInsert,
    guard?: (tx: Tx) => Promise<SkipReason | null>,
    lockKey?: string | null,
  ): Promise<{ id: string } | { duplicate: true; id: string | null } | { blocked: SkipReason }> {
    return db.transaction(async (tx) => {
      if (lockKey) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`);
      if (values.sendKey) {
        const [existing] = await tx
          .select({ id: outboundMessages.id })
          .from(outboundMessages)
          .where(eq(outboundMessages.sendKey, values.sendKey));
        if (existing) return { duplicate: true as const, id: existing.id };
      }
      if (guard) {
        const reason = await guard(tx);
        if (reason) return { blocked: reason };
      }
      const [row] = await tx
        .insert(outboundMessages)
        .values(values)
        .onConflictDoNothing({ target: outboundMessages.sendKey })
        .returning({ id: outboundMessages.id });
      return row ? { id: row.id } : { duplicate: true as const, id: null };
    });
  }

  /** Appelle Meta (ou la simulation) et note le résultat sur la ligne réservée. */
  async function deliver(
    outboundId: string,
    phoneNumberId: string,
    payload: Record<string, unknown>,
  ): Promise<{ ok: true; wamid: string; simulated: boolean } | { ok: false; error: string }> {
    try {
      const result = await api.sendMessage(phoneNumberId, payload);
      await db
        .update(outboundMessages)
        // Meta a accepté le message : « sent » ; delivered / read arriveront par webhook.
        .set({ wamid: result.wamid, status: result.simulated ? 'simule' : 'sent', statusUpdatedAt: clock() })
        .where(eq(outboundMessages.id, outboundId));
      return { ok: true, wamid: result.wamid, simulated: result.simulated };
    } catch (err) {
      const refused = err instanceof GraphApiError;
      const code = refused ? (err.code ?? `http_${err.httpStatus}`) : 'reseau';
      await db
        .update(outboundMessages)
        // Refus net de Meta : la clé d'envoi est libérée, une nouvelle tentative pourra repartir.
        // Erreur réseau (délai dépassé…) : Meta a PEUT-ÊTRE reçu le message. Dans le doute, on garde
        // la clé : la tâche rejouée n'enverra rien (mieux vaut rien qu'un doublon).
        .set({ status: 'failed', errorCode: code, statusUpdatedAt: clock(), ...(refused ? { sendKey: null } : {}) })
        .where(eq(outboundMessages.id, outboundId));
      const message = err instanceof Error ? err.message : String(err);
      // Marqué pour la surveillance : un refus de Meta se compte sur les messages, pas sur les tâches.
      return { ok: false, error: refused ? `${META_REFUSAL}${code}] ${message}` : message };
    }
  }

  async function lastInboundAt(from: { id: string }, to: Recipient): Promise<Date | null> {
    if (to.kind === 'client') {
      const [row] = await db
        .select({ at: clients.lastMessageAt })
        .from(clients)
        .where(and(eq(clients.id, to.clientId), eq(clients.whatsappNumberId, from.id)));
      return row?.at ?? null;
    }
    if (to.kind === 'gerant') {
      const [row] = await db
        .select({ at: managerWindows.lastInboundAt })
        .from(managerWindows)
        .where(and(eq(managerWindows.whatsappNumberId, from.id), eq(managerWindows.salonId, to.salonId)));
      return row?.at ?? null;
    }
    const [row] = await db
      .select({ at: barberWindows.lastInboundAt })
      .from(barberWindows)
      .where(and(eq(barberWindows.whatsappNumberId, from.id), eq(barberWindows.barberId, to.barberId)));
    return row?.at ?? null;
  }

  return {
    async send(req) {
      // Construit (et vérifie les limites) avant d'enregistrer quoi que ce soit.
      const payload = buildPayload(req.to, req.content);
      const reserved = await reserve({
        whatsappNumberId: req.from.id,
        clientId: req.clientId ?? null,
        appointmentId: req.appointmentId ?? null,
        category: req.category,
        type: recordedType(req.content),
        messageKey: req.messageKey,
        purpose: 'conversation',
        sendKey: req.sendKey ?? null,
        status: 'en_cours',
      });
      if ('duplicate' in reserved) return { ok: true, simulated: false, wamid: null, outboundId: reserved.id, duplicate: true };
      if ('blocked' in reserved) throw new Error('Envoi de conversation bloqué : impossible');
      const r = await deliver(reserved.id, req.from.phoneNumberId, payload);
      return r.ok
        ? { ok: true, simulated: r.simulated, wamid: r.wamid, outboundId: reserved.id }
        : { ok: false, outboundId: reserved.id, error: r.error };
    },

    async smartSend(req) {
      const now = clock();
      const ctx = { purpose: req.purpose, sendKey: req.sendKey };

      // 1. Ni un barber ni le gérant ne sont traités comme des clients.
      if (
        req.to.kind === 'client' &&
        ((await findBarberByPersonalPhone(db, req.from.id, req.to.waId)) || (await findManagerByPhone(db, req.from.id, req.to.waId)))
      ) {
        log.info(ctx, "Envoi annulé : ce numéro est celui d'un barber ou du gérant, pas d'un client");
        return { outcome: 'non_envoye', reason: 'pas_un_client' };
      }

      // 2. Fenêtre de 24 h → libre ou modèle.
      const windowOpen = req.purpose === 'conversation' || isWindowOpen(await lastInboundAt(req.from, req.to), now);
      const free = req.free ?? (req.template ? { key: req.template.def.name, content: freeContent(req.template) } : null);
      const mode = chooseMode({ windowOpen, hasFree: free !== null, hasTemplate: !!req.template });
      if (mode === null) {
        log.info(ctx, 'Envoi annulé : fenêtre de 24 h fermée et pas de modèle');
        return { outcome: 'non_envoye', reason: 'fenetre_fermee' };
      }
      const content = mode === 'libre' ? free!.content : templateContent(req.template!);
      const messageKey = mode === 'libre' ? free!.key : req.template!.def.name;
      const payload = buildPayload(req.to.waId, content);

      // 3. Plafonds, vérifiés dans la même transaction que la réservation.
      const isCapped = isCappedPurpose(req.purpose) && !!req.appointmentId;
      const isOffer = req.purpose === 'place_liberee' && !!req.freedSlotKey;
      const guard =
        isCapped || isOffer
          ? async (tx: Tx): Promise<SkipReason | null> => {
              let paidTemplatesOfPurpose = 0;
              let offersForSlot = 0;
              if (isCapped) {
                const [r] = await tx
                  .select({ n: sql<number>`count(*)::int` })
                  .from(outboundMessages)
                  .where(
                    and(
                      eq(outboundMessages.appointmentId, req.appointmentId!),
                      eq(outboundMessages.type, 'template'),
                      eq(outboundMessages.purpose, req.purpose),
                      ne(outboundMessages.status, 'failed'),
                    ),
                  );
                paidTemplatesOfPurpose = r?.n ?? 0;
              }
              if (isOffer) {
                const [r] = await tx
                  .select({ n: sql<number>`count(*)::int` })
                  .from(outboundMessages)
                  .where(and(eq(outboundMessages.freedSlotKey, req.freedSlotKey!), ne(outboundMessages.status, 'failed')));
                offersForSlot = r?.n ?? 0;
              }
              return capReason({ purpose: req.purpose, mode, paidTemplatesOfPurpose, offersForSlot }, limits);
            }
          : undefined;

      const reserved = await reserve(
        {
          whatsappNumberId: req.from.id,
          clientId: req.to.kind === 'client' ? req.to.clientId : null,
          barberRecipientId: req.to.kind === 'barber' ? req.to.barberId : null,
          appointmentId: req.appointmentId ?? null,
          freedSlotKey: req.freedSlotKey ?? null,
          category: mode === 'libre' ? 'service' : 'utility',
          type: recordedType(content),
          messageKey,
          purpose: req.purpose,
          sendKey: req.sendKey,
          status: 'en_cours',
        },
        guard,
        isOffer ? `offre:${req.freedSlotKey}` : isCapped ? `rdv:${req.appointmentId}` : null,
      );
      if ('duplicate' in reserved) {
        log.info(ctx, 'Déjà envoyé (tâche rejouée) : rien de plus');
        return { outcome: 'deja_envoye', outboundId: reserved.id };
      }
      if ('blocked' in reserved) {
        log.info({ ...ctx, reason: reserved.blocked }, 'Envoi annulé : plafond atteint');
        return { outcome: 'non_envoye', reason: reserved.blocked };
      }

      // 4. Envoi.
      const r = await deliver(reserved.id, req.from.phoneNumberId, payload);
      if (!r.ok) {
        log.error({ ...ctx, outboundId: reserved.id, error: r.error }, 'Envoi refusé par Meta');
        return { outcome: 'echec', mode, outboundId: reserved.id, error: r.error };
      }
      return { outcome: 'envoye', mode, simulated: r.simulated, wamid: r.wamid, outboundId: reserved.id };
    },
  };
}
