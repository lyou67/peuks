/**
 * Qui écrit (ou à qui on écrit) sur un numéro Peuks : un client, ou un barber du salon depuis
 * son numéro perso ? Le numéro perso d'un barber n'est JAMAIS traité comme un client
 * (CLAUDE.md §4.5) : pas de menu de réservation, pas de rappel, pas de filtre anti-perso.
 */
import { and, eq, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { barbers, barberWindows, managerWindows, salons, whatsappNumbers } from '../db/schema.js';

/** Salon d'un numéro Peuks (numéro de salon, ou numéro d'un barber). */
async function salonOfNumber(db: Db, whatsappNumberId: string): Promise<string | null> {
  const [row] = await db
    .select({ salonId: sql<string | null>`coalesce(${whatsappNumbers.salonId}, ${barbers.salonId})` })
    .from(whatsappNumbers)
    .leftJoin(barbers, eq(barbers.id, whatsappNumbers.barberId))
    .where(eq(whatsappNumbers.id, whatsappNumberId));
  return row?.salonId ?? null;
}

/** Le barber du salon dont c'est le numéro perso, ou null si c'est un client. */
export async function findBarberByPersonalPhone(
  db: Db,
  whatsappNumberId: string,
  waId: string,
): Promise<{ id: string; firstName: string } | null> {
  const salonId = await salonOfNumber(db, whatsappNumberId);
  if (!salonId) return null;
  const [row] = await db
    .select({ id: barbers.id, firstName: barbers.firstName })
    .from(barbers)
    // Fiche inactive (parti, ou gérant qui ne coupe plus) : ce n'est plus un « numéro barber ».
    .where(and(eq(barbers.salonId, salonId), eq(barbers.personalPhone, waId), eq(barbers.active, true)))
    .limit(1);
  return row ?? null;
}

/**
 * Le salon dont c'est le numéro perso du GÉRANT, ou null. Comme un barber, le gérant n'est jamais
 * traité comme un client (sinon sa réponse « merci » au bilan recevrait le menu de réservation).
 */
export async function findManagerByPhone(
  db: Db,
  whatsappNumberId: string,
  waId: string,
): Promise<{ salonId: string } | null> {
  const salonId = await salonOfNumber(db, whatsappNumberId);
  if (!salonId) return null;
  const [row] = await db
    .select({ salonId: salons.id })
    .from(salons)
    .where(and(eq(salons.id, salonId), eq(salons.managerPhone, waId)));
  return row ?? null;
}

/** Note la date du dernier message reçu du gérant sur ce numéro (sa fenêtre de 24 h). Ne recule jamais. */
export async function recordManagerInbound(db: Db, opts: { whatsappNumberId: string; salonId: string; at: Date }): Promise<void> {
  await db
    .insert(managerWindows)
    .values({ whatsappNumberId: opts.whatsappNumberId, salonId: opts.salonId, lastInboundAt: opts.at })
    .onConflictDoUpdate({
      target: [managerWindows.whatsappNumberId, managerWindows.salonId],
      set: { lastInboundAt: sql`greatest(${managerWindows.lastInboundAt}, excluded.last_inbound_at)` },
    });
}

/**
 * Numéro Peuks depuis lequel on écrit au gérant : celui où il a écrit en dernier (sa fenêtre de 24 h
 * y est peut-être ouverte) ; sinon le numéro du salon, sinon celui d'un salarié, sinon celui d'un loueur.
 */
export async function managerSendingNumber(
  db: Db,
  salonId: string,
): Promise<{ id: string; phoneNumberId: string } | null> {
  const [row] = await db
    .select({ id: whatsappNumbers.id, phoneNumberId: whatsappNumbers.phoneNumberId })
    .from(whatsappNumbers)
    .leftJoin(barbers, eq(barbers.id, whatsappNumbers.barberId))
    .leftJoin(managerWindows, and(eq(managerWindows.whatsappNumberId, whatsappNumbers.id), eq(managerWindows.salonId, salonId)))
    .where(and(eq(whatsappNumbers.active, true), or(eq(whatsappNumbers.salonId, salonId), eq(barbers.salonId, salonId))))
    .orderBy(
      sql`${managerWindows.lastInboundAt} desc nulls last`,
      sql`case when ${whatsappNumbers.salonId} is not null then 0 when ${barbers.status} = 'loueur' then 2 else 1 end`,
      whatsappNumbers.createdAt,
    )
    .limit(1);
  return row ?? null;
}

/**
 * Numéro Peuks depuis lequel on écrit à ce barber sur son WhatsApp perso : le sien s'il en a un,
 * sinon celui du salon.
 */
export async function barberSendingNumber(
  db: Db,
  barber: { id: string; salonId: string },
): Promise<{ id: string; phoneNumberId: string } | null> {
  const [row] = await db
    .select({ id: whatsappNumbers.id, phoneNumberId: whatsappNumbers.phoneNumberId })
    .from(whatsappNumbers)
    .where(and(eq(whatsappNumbers.active, true), or(eq(whatsappNumbers.barberId, barber.id), eq(whatsappNumbers.salonId, barber.salonId))))
    .orderBy(sql`${whatsappNumbers.barberId} is null`)
    .limit(1);
  return row ?? null;
}

/** Note la date du dernier message reçu d'un barber sur ce numéro (sa fenêtre de 24 h). Ne recule jamais. */
export async function recordBarberInbound(db: Db, opts: { whatsappNumberId: string; barberId: string; at: Date }): Promise<void> {
  await db
    .insert(barberWindows)
    .values({ whatsappNumberId: opts.whatsappNumberId, barberId: opts.barberId, lastInboundAt: opts.at })
    .onConflictDoUpdate({
      target: [barberWindows.whatsappNumberId, barberWindows.barberId],
      set: { lastInboundAt: sql`greatest(${barberWindows.lastInboundAt}, excluded.last_inbound_at)` },
    });
}
