/**
 * Écritures sur les RDV, directement contre Postgres (sans passer par le bot) : c'est la base
 * qui garantit qu'aucune double réservation n'est possible.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { cancelAppointment, createAppointment, listUpcomingAppointments, rescheduleAppointment } from '../src/agenda/appointments.js';
import type { Db } from '../src/db/client.js';
import { clients } from '../src/db/schema.js';
import { createTestDb, seedBarber } from './helpers.js';

let db: Db;
let barberId: string;
let sami: string;
let yanis: string;
const t = (iso: string) => new Date(iso);
const choix = (startsAt: string, durationMinutes = 30) => ({ serviceId: null as unknown as string, startsAt: t(startsAt), durationMinutes, priceCents: 2000 });

beforeEach(async () => {
  ({ db } = await createTestDb());
  const k = await seedBarber(db);
  barberId = k.barber.id;
  const rows = await db
    .insert(clients)
    .values([
      { whatsappNumberId: k.number.id, waId: '33600000001' },
      { whatsappNumberId: k.number.id, waId: '33600000002' },
    ])
    .returning();
  sami = rows[0]!.id;
  yanis = rows[1]!.id;
});

describe('écritures de RDV', () => {
  it('deux créations SIMULTANÉES qui se chevauchent : une passe, l’autre reçoit « pris »', async () => {
    const results = await Promise.all([
      createAppointment(db, { ...choix('2026-12-15T13:00:00Z'), barberId, clientId: sami }),
      createAppointment(db, { ...choix('2026-12-15T13:15:00Z'), barberId, clientId: yanis }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === 'pris')).toHaveLength(1);
  });

  it('déplacer un RDV sur un créneau qui chevauche son ancien horaire : accepté (même ligne)', async () => {
    const r = await createAppointment(db, { ...choix('2026-12-15T13:00:00Z', 45), barberId, clientId: sami });
    if (!r.ok) throw new Error('création impossible');
    const moved = await rescheduleAppointment(db, {
      ...choix('2026-12-15T13:30:00Z', 45),
      appointmentId: r.appointmentId,
      clientId: sami,
      now: t('2026-12-14T08:00:00Z'),
    });
    expect(moved).toEqual({ ok: true, appointmentId: r.appointmentId });
  });

  it('déplacer sur le créneau d’un autre client : refusé, le RDV ne bouge pas', async () => {
    const a = await createAppointment(db, { ...choix('2026-12-15T13:00:00Z'), barberId, clientId: sami });
    await createAppointment(db, { ...choix('2026-12-15T15:00:00Z'), barberId, clientId: yanis });
    if (!a.ok) throw new Error('création impossible');
    const moved = await rescheduleAppointment(db, { ...choix('2026-12-15T15:00:00Z'), appointmentId: a.appointmentId, clientId: sami, now: t('2026-12-14T08:00:00Z') });
    expect(moved).toEqual({ ok: false, reason: 'pris' });
    const [rdv] = await listUpcomingAppointments(db, { clientId: sami, barberId, now: t('2026-12-14T08:00:00Z') });
    expect(rdv!.startsAt.toISOString()).toBe('2026-12-15T13:00:00.000Z');
  });

  it('un client ne peut ni déplacer ni annuler le RDV d’un autre, ni un RDV passé', async () => {
    const a = await createAppointment(db, { ...choix('2026-12-15T13:00:00Z'), barberId, clientId: sami });
    if (!a.ok) throw new Error('création impossible');
    const avant = t('2026-12-14T08:00:00Z');
    expect(await cancelAppointment(db, { appointmentId: a.appointmentId, clientId: yanis, now: avant })).toEqual({ ok: false, reason: 'introuvable' });
    expect(await cancelAppointment(db, { appointmentId: a.appointmentId, clientId: sami, now: t('2026-12-15T14:00:00Z') })).toEqual({
      ok: false,
      reason: 'introuvable',
    });
    expect(await cancelAppointment(db, { appointmentId: a.appointmentId, clientId: sami, now: avant })).toEqual({ ok: true, appointmentId: a.appointmentId, late: false });
    // Annulé : n'apparaît plus dans les RDV à venir, et le créneau est libre.
    expect(await listUpcomingAppointments(db, { clientId: sami, barberId, now: avant })).toEqual([]);
    expect((await createAppointment(db, { ...choix('2026-12-15T13:00:00Z'), barberId, clientId: yanis })).ok).toBe(true);
  });
});
