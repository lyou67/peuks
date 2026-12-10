/**
 * Anti double réservation : c'est POSTGRES qui doit refuser deux RDV actifs qui se chevauchent
 * pour le même barber (contrainte d'exclusion `appointments_no_overlap`).
 */
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/client.js';
import { appointments, barbers } from '../src/db/schema.js';
import { createTestDb, seedBarber } from './helpers.js';

let db: Db;
let barberId: string;
let autreBarberId: string;

/** Samedi 12 décembre 2026, heure de Paris (UTC+1 en hiver). */
const t = (hhmm: string) => new Date(`2026-12-12T${hhmm}:00+01:00`);

function rdv(barber: string, debut: string, fin: string, status: (typeof appointments.$inferInsert)['status'] = 'confirme') {
  return db.insert(appointments).values({ barberId: barber, startsAt: t(debut), endsAt: t(fin), status }).returning();
}

/** Récupère le code d'erreur Postgres, quelle que soit la façon dont Drizzle l'emballe. */
async function pgErrorCode(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
}

beforeEach(async () => {
  ({ db } = await createTestDb());
  const a = await seedBarber(db, { phoneNumberId: '1', firstName: 'Karim' });
  barberId = a.barber.id;
  const [b] = await db.insert(barbers).values({ salonId: a.salon.id, firstName: 'Yanis', status: 'salarie' }).returning();
  autreBarberId = b!.id;
});

describe('contrainte anti double réservation', () => {
  it('REFUSE deux RDV confirmés qui se chevauchent pour le même barber', async () => {
    await rdv(barberId, '14:00', '14:30');
    // 23P01 = violation d'une contrainte d'exclusion
    expect(await pgErrorCode(rdv(barberId, '14:15', '14:45'))).toBe('23P01');
    expect(await pgErrorCode(rdv(barberId, '13:45', '14:15'))).toBe('23P01');
    expect(await pgErrorCode(rdv(barberId, '14:00', '14:30'))).toBe('23P01');
  });

  it('refuse aussi quand le 1er RDV est « non confirmé » ou « honoré »', async () => {
    await rdv(barberId, '10:00', '10:30', 'non_confirme');
    await rdv(barberId, '11:00', '11:30', 'honore');
    expect(await pgErrorCode(rdv(barberId, '10:15', '10:45'))).toBe('23P01');
    expect(await pgErrorCode(rdv(barberId, '11:15', '11:45', 'non_confirme'))).toBe('23P01');
  });

  it('accepte deux RDV qui se suivent (14h-14h30 puis 14h30-15h)', async () => {
    await rdv(barberId, '14:00', '14:30');
    expect(await pgErrorCode(rdv(barberId, '14:30', '15:00'))).toBeUndefined();
  });

  it('accepte le même créneau chez un autre barber', async () => {
    await rdv(barberId, '14:00', '14:30');
    expect(await pgErrorCode(rdv(autreBarberId, '14:00', '14:30'))).toBeUndefined();
  });

  it('un RDV annulé ou un lapin libère le créneau', async () => {
    await rdv(barberId, '14:00', '14:30', 'annule');
    await rdv(barberId, '15:00', '15:30', 'lapin');
    expect(await pgErrorCode(rdv(barberId, '14:00', '14:30'))).toBeUndefined();
    expect(await pgErrorCode(rdv(barberId, '15:00', '15:30'))).toBeUndefined();
  });

  it('un récap « en attente du Oui » ne bloque pas, mais le 2e « Oui » est refusé', async () => {
    const [a] = await rdv(barberId, '16:00', '16:30', 'en_attente_oui');
    const [b] = await rdv(barberId, '16:00', '16:30', 'en_attente_oui');
    // Les deux clients cliquent « Oui » : le premier passe, le second est refusé par Postgres.
    await db.update(appointments).set({ status: 'confirme' }).where(eq(appointments.id, a!.id));
    expect(
      await pgErrorCode(db.update(appointments).set({ status: 'confirme' }).where(eq(appointments.id, b!.id))),
    ).toBe('23P01');
  });

  it('deux insertions SIMULTANÉES : une seule passe', async () => {
    const results = await Promise.allSettled([rdv(barberId, '17:00', '17:30'), rdv(barberId, '17:10', '17:40')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
  });

  it('refuse un RDV dont la fin est avant le début', async () => {
    expect(await pgErrorCode(rdv(barberId, '18:00', '17:30'))).toBe('23514');
  });
});
