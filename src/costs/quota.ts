/**
 * Compteur mensuel par numéro : Meta offre 1 000 messages de service par numéro et par mois
 * (CLAUDE.md §6), le suivant est payant. On prévient à 800.
 */
import { and, eq, gte, lt, notInArray, sql } from 'drizzle-orm';
import { parisDate } from '../agenda/time.js';
import type { Db } from '../db/client.js';
import { outboundMessages, whatsappNumbers } from '../db/schema.js';
import { monthRange } from './costs.js';

export const FREE_SERVICE_MESSAGES = 1_000;
export const QUOTA_ALERT = 800;

export interface MonthlyUse {
  number: string;
  messages: number;
  /** Combien étaient déjà partis à `before`. */
  before: number;
}

/** Messages de service partis ce mois-ci (heure de Paris), numéro par numéro. Ni refusés, ni simulés. */
export async function serviceMessages(db: Db, month: string, before = new Date(0)): Promise<MonthlyUse[]> {
  const { from, to } = monthRange(month);
  return db
    .select({
      number: whatsappNumbers.displayPhoneNumber,
      messages: sql<number>`count(*)::int`,
      before: sql<number>`(count(*) filter (where ${outboundMessages.createdAt} < ${before.toISOString()}::timestamptz))::int`,
    })
    .from(outboundMessages)
    .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, outboundMessages.whatsappNumberId))
    .where(
      and(
        eq(outboundMessages.category, 'service'),
        notInArray(outboundMessages.status, ['failed', 'simule']),
        gte(outboundMessages.createdAt, from),
        lt(outboundMessages.createdAt, to),
      ),
    )
    .groupBy(whatsappNumbers.id, whatsappNumbers.displayPhoneNumber)
    .orderBy(whatsappNumbers.displayPhoneNumber);
}

/** Les numéros qui viennent de passer 800 messages (dans la dernière heure : une seule alerte par mois). */
export async function justOverQuotaAlert(db: Db, now: Date, sinceMs: number): Promise<MonthlyUse[]> {
  const use = await serviceMessages(db, parisDate(now).slice(0, 7), new Date(now.getTime() - sinceMs));
  return use.filter((u) => u.messages >= QUOTA_ALERT && u.before < QUOTA_ALERT);
}
