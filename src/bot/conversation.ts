/**
 * Mémoire du parcours d'un client (table conversations) : lecture, écriture, et « prise »
 * atomique d'un bouton « Oui » (un seul traitement possible par code, même en cas de double clic).
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { conversations } from '../db/schema.js';

export type Conversation = typeof conversations.$inferSelect;
export type ConversationPatch = Partial<Omit<typeof conversations.$inferInsert, 'id' | 'clientId'>>;

/** Après 24 h sans message du client, on repart de zéro (et le compteur de messages aussi). */
export const CONVERSATION_RESET_MS = 24 * 60 * 60 * 1000;

/** Ce qui survit d'un parcours à l'autre : tout le reste DOIT être dans EMPTY_FLOW. */
type Kept = 'step' | 'doneToken' | 'botMessages' | 'flowStartedAt' | 'lastInboundAt' | 'updatedAt';

/**
 * Champs remis à zéro quand un parcours se termine ou repart du début. Une nouvelle colonne de
 * `conversations` oubliée ici ne compile pas (panne du 23/12/2026 : le barber choisi restait).
 */
export const EMPTY_FLOW = {
  intent: null,
  barberId: null,
  referredFromBarberId: null,
  anyBarber: false,
  serviceId: null,
  day: null,
  page: 0,
  slotStartsAt: null,
  appointmentId: null,
  pendingToken: null,
  nudged: false,
  vocalNoticed: false,
  photoNoticed: false,
} satisfies Required<Omit<ConversationPatch, Kept>>;

export async function loadConversation(db: Db, clientId: string, now: Date): Promise<Conversation> {
  await db
    .insert(conversations)
    .values({ clientId, lastInboundAt: now })
    .onConflictDoNothing({ target: conversations.clientId });
  const [row] = await db.select().from(conversations).where(eq(conversations.clientId, clientId));
  if (!row) throw new Error('Conversation introuvable après insertion');
  return row;
}

/**
 * Enregistre les champs modifiés. `restartFlow` remet l'horloge du parcours à l'heure de la
 * base (même horloge que outbound_messages.created_at, pour rattacher les messages au RDV).
 */
export async function saveConversation(db: Db, id: string, patch: ConversationPatch, restartFlow = false): Promise<void> {
  if (Object.keys(patch).length === 0 && !restartFlow) return;
  await db
    .update(conversations)
    .set({ ...patch, ...(restartFlow ? { flowStartedAt: sql`now()` } : {}), updatedAt: sql`now()` })
    .where(eq(conversations.id, id));
}

/**
 * Prend le bouton portant ce code, si c'est bien celui attendu. Une seule requête : si deux
 * clics arrivent en même temps, un seul obtient la ligne. Le code est aussitôt noté comme traité.
 */
export async function claimToken(db: Db, id: string, token: string): Promise<boolean> {
  const rows = await db
    .update(conversations)
    .set({ step: 'validation', pendingToken: null, doneToken: token, updatedAt: sql`now()` })
    .where(and(eq(conversations.id, id), eq(conversations.pendingToken, token)))
    .returning({ id: conversations.id });
  return rows.length === 1;
}
