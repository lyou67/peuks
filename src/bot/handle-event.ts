/**
 * Traitement d'un événement webhook (APRÈS la réponse 200 à Meta).
 *
 * Étape 1 seulement :
 * - message texte → menu [Réserver] [Modifier] [Annuler] (+ phrase RGPD si nouveau client) ;
 * - clic sur un bouton → « Bien reçu : <bouton> — cette fonction arrive bientôt » ;
 * - autre type (image, vocal, sticker…) → on enregistre, on ne répond pas (dans le doute, le
 *   bot se tait et laisse le barber répondre) ;
 * - statut (sent, delivered, read, failed) → on met à jour outbound_messages, sans répondre.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/client.js';
import { barbers, clients, inboundEvents, outboundMessages, salons, whatsappNumbers } from '../db/schema.js';
import { fr, MENU_BUTTONS, texteAccueil } from '../messages/fr.js';
import type { InboundMessageEvent, StatusEvent, WebhookEvent } from '../whatsapp/parse.js';
import type { Sender } from '../whatsapp/sender.js';

export interface HandlerDeps {
  db: Db;
  sender: Sender;
  log: FastifyBaseLogger;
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
      barberName: barbers.firstName,
      salonName: salons.name,
    })
    .from(whatsappNumbers)
    .leftJoin(barbers, eq(barbers.id, whatsappNumbers.barberId))
    .leftJoin(salons, eq(salons.id, whatsappNumbers.salonId))
    .where(and(eq(whatsappNumbers.phoneNumberId, phoneNumberId), eq(whatsappNumbers.active, true)))
    .limit(1);
  return row ?? null;
}

export async function handleEvent(deps: HandlerDeps, event: WebhookEvent): Promise<void> {
  const { db, log } = deps;
  const number = await findNumber(db, event.phoneNumberId);

  // 1) Idempotence : si l'événement est déjà connu, on s'arrête là.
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
  const inboundId = inserted[0]?.id;
  if (!inboundId) {
    log.info({ kind: event.kind }, 'Événement déjà traité, ignoré (doublon Meta)');
    return;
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
    .set({
      status,
      statusUpdatedAt: new Date(),
      ...(event.billable !== null ? { billable: event.billable } : {}),
      ...(event.pricingCategory ? { pricingCategory: event.pricingCategory } : {}),
      ...(event.errorCode ? { errorCode: event.errorCode } : {}),
    })
    .where(and(eq(outboundMessages.wamid, event.wamid), sql`${currentRank} < ${rank}`));
}

async function handleMessage(
  deps: HandlerDeps,
  event: InboundMessageEvent,
  number: NonNullable<Awaited<ReturnType<typeof findNumber>>>,
  inboundId: string,
): Promise<void> {
  const { db, sender, log } = deps;

  // Client : créé au premier message, rattaché au numéro WhatsApp du barber.
  const [client] = await db
    .insert(clients)
    .values({
      whatsappNumberId: number.id,
      waId: event.from,
      firstName: event.profileName,
      lastMessageAt: event.timestamp ?? new Date(),
    })
    .onConflictDoUpdate({
      target: [clients.whatsappNumberId, clients.waId],
      set: {
        lastMessageAt: event.timestamp ?? new Date(),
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

  const from = { id: number.id, phoneNumberId: number.phoneNumberId };
  const content = event.content;

  if (content.type === 'text') {
    const nom = number.barberName ?? number.salonName ?? 'ton barber';
    const premierMessage = client.rgpdNoticeSentAt === null;
    const result = await sender.send({
      from,
      to: event.from,
      clientId: client.id,
      category: 'service',
      messageKey: premierMessage ? 'menu_accueil+info_rgpd' : 'menu_accueil',
      content: { type: 'buttons', body: texteAccueil(nom, premierMessage), buttons: [...MENU_BUTTONS] },
    });
    // En simulation, la phrase RGPD n'a pas vraiment été reçue : on ne la marque pas comme envoyée.
    if (result.ok && !result.simulated && premierMessage) {
      await db.update(clients).set({ rgpdNoticeSentAt: new Date() }).where(eq(clients.id, client.id));
    }
    if (!result.ok) log.error({ outboundId: result.outboundId, error: result.error }, 'Envoi du menu échoué');
    return;
  }

  if (content.type === 'button_reply' || content.type === 'list_reply') {
    // On affiche le titre de NOTRE bouton (fr.ts), pas celui renvoyé par le téléphone.
    const known = MENU_BUTTONS.find((b) => b.id === content.id);
    const result = await sender.send({
      from,
      to: event.from,
      clientId: client.id,
      category: 'service',
      messageKey: 'fonction_bientot',
      content: { type: 'text', body: fr.fonctionBientot(known?.title ?? (content.title || 'ton choix')) },
    });
    if (!result.ok) log.error({ outboundId: result.outboundId, error: result.error }, 'Envoi de la réponse au bouton échoué');
    return;
  }

  log.info({ type: content.rawType }, 'Type de message non géré : enregistré, pas de réponse');
}
