/**
 * Ce que le bot ne comprend pas : texte libre, vocal, photo. Sert à mesurer ce que l'IA apporterait
 * avant de la coder (npm run incompris). Voir la table `misunderstood_messages`.
 */
import { lt } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { misunderstoodMessages } from '../db/schema.js';

export const MISUNDERSTOOD_KEEP_DAYS = 60;
export const MISUNDERSTOOD_TEXT_MAX = 500;
export type MisunderstoodType = 'texte' | 'vocal' | 'photo';

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu;
/** 8 chiffres ou plus, avec ou sans espaces, points, tirets, parenthèses. */
const PHONE = /\+?\(?\d(?:[\s.\-()]{0,3}\d){7,}/g;

/** Masque les numéros et les e-mails AVANT de couper : un numéro ne reste jamais à moitié. */
export function maskPersonal(text: string): string {
  const masked = text.replace(EMAIL, '[e-mail]').replace(PHONE, '[numéro]');
  return [...masked].slice(0, MISUNDERSTOOD_TEXT_MAX).join('');
}

/**
 * Le numéro habituel d'un barber (coexistence) reçoit aussi ses messages perso. Les autres
 * (SIM dédiée, numéro de test) ne servent qu'à Peuks.
 */
export const isDedicatedNumber = (kind: 'test' | 'coexistence' | 'sim_dediee') => kind !== 'coexistence';

export async function recordMisunderstood(
  db: Db,
  opts: { clientId: string; type: MisunderstoodType; text?: string; step: string; now: Date },
): Promise<void> {
  await db.insert(misunderstoodMessages).values({
    clientId: opts.clientId,
    type: opts.type,
    body: opts.type === 'texte' && opts.text ? maskPersonal(opts.text) : null,
    step: opts.step,
    createdAt: opts.now,
  });
}

export async function purgeMisunderstood(db: Db, now: Date): Promise<void> {
  const limit = new Date(now.getTime() - MISUNDERSTOOD_KEEP_DAYS * 24 * 60 * 60_000);
  await db.delete(misunderstoodMessages).where(lt(misunderstoodMessages.createdAt, limit));
}
