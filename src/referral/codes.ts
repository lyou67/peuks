/**
 * Codes « RDV-7F3K » : le client passe du WhatsApp de son barber à celui du collègue qui a son
 * propre numéro. Le code porte le créneau choisi, rien sur le client. Valable 30 min, une fois.
 */
import { randomInt } from 'node:crypto';
import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { referralCodes } from '../db/schema.js';

export const REFERRAL_CODE_MINUTES = 30;
/** Sans I, L, O, 0 ni 1 : on doit pouvoir le recopier sans se tromper. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const PATTERN = new RegExp(`\\bRDV-([${ALPHABET}]{4})\\b`, 'i');

export const codeMessage = (code: string) => `RDV-${code}`;

/** Le code contenu dans un message du client, ou null. Le tiret est obligatoire (« rdv demain »). */
export function parseReferralCode(text: string): string | null {
  return PATTERN.exec(text)?.[1]?.toUpperCase() ?? null;
}

export interface ReferralTarget {
  whatsappNumberId: string;
  barberId: string;
  originBarberId: string;
  serviceId: string;
  startsAt: Date;
}

export async function createReferralCode(db: Db, target: ReferralTarget, now: Date): Promise<string> {
  // Ménage : les codes périmés depuis un jour libèrent leur valeur.
  await db.delete(referralCodes).where(lt(referralCodes.expiresAt, new Date(now.getTime() - 24 * 3_600_000)));
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    const rows = await db
      .insert(referralCodes)
      .values({ ...target, code, expiresAt: new Date(now.getTime() + REFERRAL_CODE_MINUTES * 60_000) })
      .onConflictDoNothing({ target: referralCodes.code })
      .returning({ id: referralCodes.id });
    if (rows.length > 0) return code;
  }
  throw new Error('Impossible de créer un code de report');
}

/**
 * Prend le code, sur le numéro où il est attendu. Une seule requête : il ne sert qu'une fois.
 * null = inconnu, expiré, déjà utilisé ou envoyé sur un autre numéro.
 */
export async function claimReferralCode(
  db: Db,
  opts: { code: string; whatsappNumberId: string; now: Date },
): Promise<Omit<ReferralTarget, 'whatsappNumberId'> | null> {
  const [row] = await db
    .update(referralCodes)
    .set({ usedAt: opts.now })
    .where(
      and(
        eq(referralCodes.code, opts.code),
        eq(referralCodes.whatsappNumberId, opts.whatsappNumberId),
        isNull(referralCodes.usedAt),
        gt(referralCodes.expiresAt, opts.now),
      ),
    )
    .returning({
      barberId: referralCodes.barberId,
      originBarberId: referralCodes.originBarberId,
      serviceId: referralCodes.serviceId,
      startsAt: referralCodes.startsAt,
    });
  return row ?? null;
}
