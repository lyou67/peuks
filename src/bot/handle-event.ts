/**
 * Traitement d'un événement webhook (APRÈS la réponse 200 à Meta).
 *
 * - message texte ou clic (bouton / liste) → parcours de réservation (src/bot/flow.ts) ;
 * - vocal ou photo → parcours aussi (il dit une fois qu'il ne les lit pas), sauf sur le numéro
 *   habituel d'un barber hors parcours ;
 * - autre type (sticker, vidéo…) → on enregistre, on ne répond pas ;
 * - statut (sent, delivered, read, failed) → on met à jour outbound_messages, sans répondre.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/client.js';
import { barbers, clients, inboundEvents, outboundMessages, salons, whatsappNumbers } from '../db/schema.js';
import type { InboundMessageEvent, StatusEvent, WebhookEvent } from '../whatsapp/parse.js';
import type { Sender } from '../whatsapp/sender.js';
import { findBarberByPersonalPhone, findManagerByPhone, recordBarberInbound, recordManagerInbound } from '../whatsapp/contacts.js';
import { handleBarberButton } from './barber-buttons.js';
import { handleClientMessage } from './flow.js';
import { loadTeam } from '../agenda/team.js';
import { attachManualAppointments } from '../agenda/manual.js';
import { isDedicatedNumber } from '../incompris/record.js';
import { hidden } from '../privacy/erase.js';
import { IDS } from './screens.js';
import type { Policy } from '../reminders/rules.js';

/** Valeur par défaut de MAX_BOT_MESSAGES_PER_BOOKING. */
export const DEFAULT_MAX_BOT_MESSAGES_PER_BOOKING = 15;

export interface HandlerDeps {
  db: Db;
  sender: Sender;
  log: FastifyBaseLogger;
  /** Horloge (remplaçable dans les tests). */
  now?: () => Date;
  /** Plafond de messages du bot par RDV (MAX_BOT_MESSAGES_PER_BOOKING). */
  maxBotMessagesPerBooking?: number;
  /** Règles métier : annulation tardive, durée des offres de la liste d'attente… */
  policy?: Policy;
  /** Adresse publique du serveur (PUBLIC_BASE_URL), pour les liens envoyés aux clients. */
  publicBaseUrl?: string | undefined;
}

/** Clé d'idempotence : un message = son wamid ; un statut = wamid + statut. */
export function eventKey(e: WebhookEvent): string {
  return e.kind === 'message' ? e.wamid : `${e.wamid}:${e.status}`;
}

/** Ordre des statuts : on ne revient jamais en arrière (Meta peut les envoyer dans le désordre). */
const STATUS_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };

async function findNumber(db: Db, phoneNumberId: string) {
  const [row] = await db
    .select({
      id: whatsappNumbers.id,
      phoneNumberId: whatsappNumbers.phoneNumberId,
      barberId: whatsappNumbers.barberId,
      kind: whatsappNumbers.kind,
      barberActive: barbers.active,
      barberStatus: barbers.status,
      salonId: salons.id,
      salon: {
        name: salons.name,
        address: salons.address,
        accessInfo: salons.accessInfo,
        paymentMethods: salons.paymentMethods,
        displayedPrices: salons.displayedPrices,
        childMinAge: salons.childMinAge,
        latePolicy: salons.latePolicy,
        googleReviewUrl: salons.googleReviewUrl,
        reviewPsEnabled: salons.reviewPsEnabled,
      },
    })
    .from(whatsappNumbers)
    .leftJoin(barbers, eq(barbers.id, whatsappNumbers.barberId))
    // Salon du numéro (numéro unique de salon) ou du barber (cas par défaut).
    .leftJoin(salons, eq(salons.id, sql`coalesce(${whatsappNumbers.salonId}, ${barbers.salonId})`))
    .where(and(eq(whatsappNumbers.phoneNumberId, phoneNumberId), eq(whatsappNumbers.active, true)))
    .limit(1);
  return row ?? null;
}

export async function handleEvent(deps: HandlerDeps, incoming: WebhookEvent): Promise<void> {
  const { db, log } = deps;
  // Après un effacement, les identifiants Meta (qui contiennent le numéro) ne sont gardés que sous
  // forme d'empreinte : on reconnaît ce qui revient sans jamais le réécrire en clair.
  let event = incoming;
  const erasedId = hidden(incoming.wamid);
  if (incoming.kind === 'message') {
    const [gone] = await db.select({ id: inboundEvents.id }).from(inboundEvents).where(eq(inboundEvents.eventKey, erasedId));
    if (gone) {
      log.info({ kind: incoming.kind }, 'Événement déjà traité (client effacé), ignoré');
      return;
    }
  } else {
    const [sent] = await db.select({ id: outboundMessages.id }).from(outboundMessages).where(eq(outboundMessages.wamid, erasedId));
    if (sent) event = { ...incoming, wamid: erasedId };
  }
  const number = await findNumber(db, event.phoneNumberId);

  // 1) Idempotence : un événement déjà TRAITÉ est ignoré. Un événement enregistré mais pas fini
  //    (serveur coupé, erreur) est repris : c'est la nouvelle tentative de la file de tâches.
  const inserted = await db
    .insert(inboundEvents)
    .values({
      eventKey: eventKey(event),
      kind: event.kind,
      wamid: event.wamid,
      phoneNumberId: event.phoneNumberId,
      whatsappNumberId: number?.id ?? null,
      detail: event.kind === 'message' ? event.content.type === 'unsupported' ? event.content.rawType : event.content.type : event.status,
    })
    .onConflictDoNothing({ target: inboundEvents.eventKey })
    .returning({ id: inboundEvents.id });
  let inboundId = inserted[0]?.id;
  if (!inboundId) {
    const [known] = await db
      .select({ id: inboundEvents.id, processedAt: inboundEvents.processedAt })
      .from(inboundEvents)
      .where(eq(inboundEvents.eventKey, eventKey(event)));
    if (!known || known.processedAt) {
      log.info({ kind: event.kind }, 'Événement déjà traité, ignoré (doublon Meta)');
      return;
    }
    inboundId = known.id;
    await db.update(inboundEvents).set({ error: null }).where(eq(inboundEvents.id, inboundId));
  }

  try {
    if (event.kind === 'status') {
      await handleStatus(db, event);
    } else if (!number) {
      // Numéro pas (ou plus) branché chez nous : on n'envoie rien.
      log.warn({ phoneNumberId: event.phoneNumberId }, 'Message reçu sur un numéro inconnu ou inactif');
    } else {
      await handleMessage(deps, event, number, inboundId);
    }
    // Horloge de la base (comme received_at) : sinon un décalage avec l'horloge du serveur fausse la durée.
    await db.update(inboundEvents).set({ processedAt: sql`now()` }).where(eq(inboundEvents.id, inboundId));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db.update(inboundEvents).set({ error: message.slice(0, 500) }).where(eq(inboundEvents.id, inboundId));
    throw err;
  }
}

async function handleStatus(db: Db, event: StatusEvent): Promise<void> {
  const rank = STATUS_RANK[event.status];
  if (rank === undefined) return; // statut inconnu : enregistré dans inbound_events, rien d'autre
  const status = event.status as 'sent' | 'delivered' | 'read' | 'failed';
  const currentRank = sql`case ${outboundMessages.status}
    when 'en_cours' then 0 when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 when 'failed' then 4
    when 'simule' then 99 end`;
  await db
    .update(outboundMessages)
    .set({ status, statusUpdatedAt: new Date(), ...(event.errorCode ? { errorCode: event.errorCode } : {}) })
    .where(and(eq(outboundMessages.wamid, event.wamid), sql`${currentRank} < ${rank}`));

  // Facturation : enregistrée quel que soit l'ordre d'arrivée des statuts (Meta ne met l'objet
  // `pricing` que dans UN des webhooks sent / delivered / read, et ils arrivent parfois dans le désordre).
  if (event.pricingType || event.pricingCategory || event.billable !== null) {
    await db
      .update(outboundMessages)
      .set({
        ...(event.billable !== null ? { billable: event.billable } : {}),
        ...(event.pricingCategory ? { pricingCategory: event.pricingCategory } : {}),
        ...(event.pricingType ? { pricingType: event.pricingType } : {}),
        ...(event.pricingSubtype ? { pricingSubtype: event.pricingSubtype } : {}),
      })
      .where(eq(outboundMessages.wamid, event.wamid));
  }
}

async function handleMessage(
  deps: HandlerDeps,
  event: InboundMessageEvent,
  number: NonNullable<Awaited<ReturnType<typeof findNumber>>>,
  inboundId: string,
): Promise<void> {
  const { db, sender, log } = deps;
  const receivedAt = event.timestamp ?? deps.now?.() ?? new Date();

  // Le numéro perso d'un barber du salon n'est JAMAIS un client : on note sa fenêtre de 24 h,
  // sans menu de réservation. Seuls ses clics (« T'es à l'heure ? », retard d'un client) agissent.
  const barber = await findBarberByPersonalPhone(db, number.id, event.from);
  if (barber) {
    await recordBarberInbound(db, { whatsappNumberId: number.id, barberId: barber.id, at: receivedAt });
    log.info({ type: event.content.type }, 'Message du numéro perso d\'un barber : pas traité comme un client');
    if (event.content.type === 'button_reply') {
      await handleBarberButton(deps, {
        barberId: barber.id,
        number: { id: number.id, phoneNumberId: number.phoneNumberId },
        waId: event.from,
        buttonId: event.content.id,
        wamid: event.wamid,
      });
    }
    return;
  }

  // Le gérant (quand il ne coupe pas lui-même) : même règle. Sa fenêtre de 24 h sert au bilan du dimanche.
  const manager = await findManagerByPhone(db, number.id, event.from);
  if (manager) {
    await recordManagerInbound(db, { whatsappNumberId: number.id, salonId: manager.salonId, at: receivedAt });
    log.info({ type: event.content.type }, 'Message du numéro perso du gérant : pas traité comme un client');
    return;
  }

  // Le barber de ce numéro ne coupe plus. Loueur parti : ses clients sont à lui, personne ne les
  // reprend. Sinon (salarié parti, gérant qui ne coupe plus) : c'est un numéro du salon, « Avec qui ? ».
  const off = number.barberId !== null && number.barberActive === false;
  if (off && number.barberStatus === 'loueur') {
    log.info('Numéro d\'un loueur qui n\'est plus là : pas de réponse');
    return;
  }
  const numberBarberId = off ? null : number.barberId;

  // « Oui, supprimer » d'une personne déjà effacée (double clic) : on ne recrée pas sa fiche.
  if (event.content.type === 'button_reply' && (event.content.id.startsWith(IDS.supprimerOui) || event.content.id === IDS.supprimerNon)) {
    const [known] = await db
      .select({ id: clients.id })
      .from(clients)
      .where(and(eq(clients.whatsappNumberId, number.id), eq(clients.waId, event.from)));
    if (!known) return;
  }

  // Client : créé au premier message, rattaché au numéro WhatsApp du barber.
  const [client] = await db
    .insert(clients)
    .values({
      whatsappNumberId: number.id,
      waId: event.from,
      firstName: event.profileName,
      lastMessageAt: receivedAt,
    })
    .onConflictDoUpdate({
      target: [clients.whatsappNumberId, clients.waId],
      set: {
        // Fenêtre de 24 h : ne recule jamais (un vieux webhook rejoué ne la referme pas).
        lastMessageAt: sql`greatest(${clients.lastMessageAt}, excluded.last_message_at)`,
        firstName: sql`coalesce(${clients.firstName}, excluded.first_name)`,
      },
    })
    .returning();
  if (!client) throw new Error('Client introuvable après insertion');
  await db.update(inboundEvents).set({ clientId: client.id }).where(eq(inboundEvents.id, inboundId));

  if (client.excluded) {
    log.info('Contact exclu par le barber : pas de réponse');
    return;
  }

  const content = event.content;
  if (content.type === 'unsupported' && content.rawType !== 'audio' && content.rawType !== 'image') {
    log.info({ type: content.rawType }, 'Type de message non géré : enregistré, pas de réponse');
    return;
  }

  if (!number.salonId || !number.salon) {
    log.warn('Numéro sans salon : pas de réponse');
    return;
  }
  const team = await loadTeam(db, number.salonId);
  if (!numberBarberId && !team.some((b) => b.status !== 'loueur')) {
    log.warn('Numéro de salon sans aucun barber : pas de réponse');
    return;
  }

  // Le barber avait noté un RDV à son numéro avant qu'il n'écrive : on le relie à sa fiche.
  await attachManualAppointments(db, {
    clientId: client.id,
    waId: event.from,
    salonId: number.salonId,
    numberBarberId,
    now: deps.now?.() ?? new Date(),
  });

  await handleClientMessage(
    {
      db,
      sender,
      log,
      now: deps.now?.() ?? new Date(),
      maxBotMessages: deps.maxBotMessagesPerBooking ?? DEFAULT_MAX_BOT_MESSAGES_PER_BOOKING,
      ...(deps.policy ? { policy: deps.policy } : {}),
      publicBaseUrl: deps.publicBaseUrl,
      number: { id: number.id, phoneNumberId: number.phoneNumberId, barberId: numberBarberId, dedicated: isDedicatedNumber(number.kind) },
      team,
      sendKeyPrefix: `reply:${event.wamid}`,
      salon: { id: number.salonId, ...number.salon },
      client: { id: client.id, waId: event.from, rgpdNoticeSentAt: client.rgpdNoticeSentAt, greeting: client.greeting },
    },
    content,
  );
}
