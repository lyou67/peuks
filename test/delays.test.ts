import { beforeEach, describe, expect, it } from 'vitest';
import { applyDelayKind, computeShifts, effectiveDelay, loadDayDelay, markDelayNotified, pressDelay, servingOrder, type DelayAppt, type DelayState } from '../src/agenda/delays.js';
import { parisDateTime } from '../src/agenda/time.js';
import type { Db } from '../src/db/client.js';
import { rescheduleAppointment } from '../src/agenda/appointments.js';
import { appointments, clients, services } from '../src/db/schema.js';
import { heure } from '../src/messages/fr.js';
import { createTestDb, seedBarber } from './helpers.js';

const DAY = '2026-12-19'; // samedi
const at = (h: number, m = 0) => parisDateTime(DAY, h * 60 + m);
const appt = (id: string, h: number, m: number, minutes: number, notified = 0): DelayAppt => ({
  id,
  startsAt: at(h, m),
  endsAt: new Date(at(h, m).getTime() + minutes * 60_000),
  notifiedShiftMinutes: notified,
});

/** « Le barber a déclaré N minutes de retard à partir de ce RDV. » */
const from = (anchor: DelayAppt, minutes: number): DelayState => ({ minutes, anchorId: anchor.id, anchorStartsAt: anchor.startsAt });

describe('cascade des retards (fonction pure)', () => {
  // 14h-14h30, 14h30-15h, 15h-15h30, trou, 16h-16h30
  const day = [appt('a', 14, 0, 30), appt('b', 14, 30, 30), appt('c', 15, 0, 30), appt('d', 16, 0, 30)];

  it('le retard se propage aux RDV qui se suivent', () => {
    const s = computeShifts(day, from(day[0]!, 20), at(14, 5));
    expect(s.map((x) => x.shiftMinutes)).toEqual([20, 20, 20, 0]);
    expect(heure(s[1]!.newStartsAt)).toBe('14h50');
  });

  it('un trou dans le planning absorbe le retard', () => {
    const s = computeShifts(day, from(day[0]!, 40), at(14, 5));
    // c finit à 16h10 au lieu de 15h30 : d est décalé de 10 seulement.
    expect(s.map((x) => x.shiftMinutes)).toEqual([40, 40, 40, 10]);
    const big = computeShifts(day, from(day[0]!, 20), at(14, 5));
    expect(big[3]!.shiftMinutes).toBe(0);
  });

  it('seuls les clients décalés de PLUS de 10 min sont à prévenir (pas celui déjà installé)', () => {
    const ten = computeShifts(day, from(day[0]!, 10), at(14, 5));
    expect(ten.some((x) => x.needsNotice)).toBe(false);
    const twenty = computeShifts(day, from(day[0]!, 20), at(14, 5));
    // a a commencé à 14h : on ne le prévient pas, il est déjà là.
    expect(twenty.map((x) => x.needsNotice)).toEqual([false, true, true, false]);
  });

  it('un client déjà prévenu n’est jamais rappelé pour venir plus tôt ; au plus « tu peux venir à … »', () => {
    const notified = [appt('a', 14, 0, 30), appt('b', 14, 30, 30, 20)];
    const s = computeShifts(notified, from(notified[0]!, 10), at(14, 5));
    expect(s[1]!.needsNotice).toBe(false);
    expect(heure(s[1]!.canComeEarlierAt!)).toBe('14h40');
  });

  it('le seuil de 10 min se compte depuis la DERNIÈRE heure donnée au client', () => {
    const notified = [appt('a', 14, 0, 30), appt('b', 14, 30, 30, 20)];
    // On lui a dit 14h50. 15h00 : 10 min de plus, pas de message. 15h01 : message.
    expect(computeShifts(notified, from(notified[0]!, 30), at(14, 5))[1]!.needsNotice).toBe(false);
    expect(computeShifts(notified, from(notified[0]!, 31), at(14, 5))[1]!.needsNotice).toBe(true);
    expect(computeShifts(notified, from(notified[0]!, 40), at(14, 5))[1]!.needsNotice).toBe(true);
  });

  it('un client dont l’heure PRÉVUE est passée reste à prévenir tant que l’heure qu’on lui a donnée ne l’est pas', () => {
    const notified = [appt('a', 14, 0, 30, 60), appt('b', 14, 30, 30, 60)];
    expect(computeShifts(notified, from(notified[0]!, 80), at(15, 10))[1]!.needsNotice).toBe(true);
    // Passé 15h30 (l'heure donnée), il est au salon : plus de message.
    expect(computeShifts(notified, from(notified[0]!, 80), at(15, 35))[1]!.needsNotice).toBe(false);
  });

  it('le retard reste affiché tant que le dernier RDV décalé n’est pas fini, puis retombe à 0', () => {
    expect(effectiveDelay(day, from(day[0]!, 20), at(14, 10))).toBe(20);
    // 15h45 : le RDV de 15h a commencé à 15h20, il est encore en cours.
    expect(effectiveDelay(day, from(day[0]!, 20), at(15, 45))).toBe(20);
    expect(effectiveDelay(day, from(day[0]!, 20), at(15, 55))).toBe(0);
  });

  it('ancre annulée depuis : le retard vaut à partir de son heure prévue', () => {
    const rest = day.slice(1); // a (14h) a été annulé
    const s = computeShifts(rest, from(day[0]!, 60), at(14, 5));
    expect(s.map((x) => [x.id, x.shiftMinutes])).toEqual([['b', 30], ['c', 30], ['d', 0]]);
  });

  it('client en retard accepté : il est attendu plus tard, et les suivants sont poussés', () => {
    const late = [appt('a', 14, 0, 30), { ...appt('b', 14, 30, 30), clientLateMinutes: 15 }, appt('c', 15, 0, 30)];
    const s = computeShifts(late, { minutes: 0, anchorId: null, anchorStartsAt: null }, at(14, 20));
    expect(s.map((x) => x.shiftMinutes)).toEqual([0, 15, 15]);
  });

  it('« il passe après le suivant » : le suivant garde son heure, le retardataire passe derrière lui', () => {
    const late = [{ ...appt('a', 14, 0, 30), clientLateMinutes: 10, passAfterId: 'b' }, appt('b', 14, 30, 30), appt('c', 15, 0, 30)];
    expect(servingOrder(late).map((a) => a.id)).toEqual(['b', 'a', 'c']);
    const s = computeShifts(late, { minutes: 0, anchorId: null, anchorStartsAt: null }, at(13, 55));
    expect(s.map((x) => [x.id, heure(x.newStartsAt)])).toEqual([['b', '14h30'], ['a', '15h'], ['c', '15h30']]);
  });

  it('« après le suivant » mais le suivant a été annulé : il garde sa place dans l’ordre', () => {
    const late = [{ ...appt('a', 14, 0, 30), clientLateMinutes: 10, passAfterId: 'disparu' }, appt('c', 15, 0, 30)];
    expect(servingOrder(late).map((a) => a.id)).toEqual(['a', 'c']);
  });

  it('boutons : −10 ne descend jamais sous 0, « À l’heure » remet à 0', () => {
    expect(applyDelayKind(5, 'moins_10')).toBe(0);
    expect(applyDelayKind(30, 'moins_10')).toBe(20);
    expect(applyDelayKind(30, 'a_l_heure')).toBe(0);
    expect(applyDelayKind(0, 'plus_20')).toBe(20);
  });
});

describe('retards en base', () => {
  let db: Db;
  beforeEach(async () => {
    ({ db } = await createTestDb());
  });

  async function addAppt(barberId: string, h: number, m: number) {
    const [row] = await db
      .insert(appointments)
      .values({ barberId, startsAt: at(h, m), endsAt: new Date(at(h, m).getTime() + 30 * 60_000), status: 'confirme' })
      .returning();
    return row!;
  }

  it('le retard d’un barber ne touche jamais les clients d’un autre barber', async () => {
    const karim = await seedBarber(db, { phoneNumberId: 'k', firstName: 'Karim' });
    const yanis = await seedBarber(db, { phoneNumberId: 'y', firstName: 'Yanis' });
    await addAppt(karim.barber.id, 14, 0);
    await addAppt(karim.barber.id, 14, 30);
    await addAppt(yanis.barber.id, 14, 30);
    const now = at(14, 5);
    await pressDelay(db, { barberId: karim.barber.id, kind: 'plus_20', now });
    expect((await loadDayDelay(db, karim.barber.id, DAY, now)).shifts.map((s) => s.shiftMinutes)).toEqual([20, 20]);
    const y = await loadDayDelay(db, yanis.barber.id, DAY, now);
    expect(y.currentMinutes).toBe(0);
    expect(y.shifts.map((s) => s.shiftMinutes)).toEqual([0]);
  });

  it('les clics s’additionnent, « prévenu » enregistre le décalage annoncé', async () => {
    const { barber } = await seedBarber(db);
    await addAppt(barber.id, 14, 0);
    const b = await addAppt(barber.id, 14, 30);
    const now = at(14, 5);
    await pressDelay(db, { barberId: barber.id, kind: 'plus_10', now });
    expect(await pressDelay(db, { barberId: barber.id, kind: 'plus_10', now })).toBe(20);
    expect(await markDelayNotified(db, { barberId: barber.id, appointmentId: b.id, now })).toBe(true);
    const after = await loadDayDelay(db, barber.id, DAY, now);
    expect(after.shifts.find((s) => s.id === b.id)!.needsNotice).toBe(false);
    // Plus rien à prévenir : refusé.
    expect(await markDelayNotified(db, { barberId: barber.id, appointmentId: b.id, now })).toBe(false);
  });

  // Non-régression (16/12/2026) : la cascade regardait l'heure de fin PRÉVUE. À 15h10 les deux RDV
  // « étaient finis », l'écran affichait « À l'heure », et +10 remettait les clients à leur heure.
  it('RDV 14h et 14h30, +60 à 14h05, puis +10 à 15h10 : le 2e client passe à 15h40', async () => {
    const { barber } = await seedBarber(db);
    await addAppt(barber.id, 14, 0);
    const second = await addAppt(barber.id, 14, 30);
    for (let i = 0; i < 3; i++) await pressDelay(db, { barberId: barber.id, kind: 'plus_20', now: at(14, 5) });

    const before = await loadDayDelay(db, barber.id, DAY, at(15, 10));
    expect(before.currentMinutes).toBe(60);
    expect(heure(before.shifts.find((s) => s.id === second.id)!.newStartsAt)).toBe('15h30');

    expect(await pressDelay(db, { barberId: barber.id, kind: 'plus_10', now: at(15, 10) })).toBe(70);
    const after = await loadDayDelay(db, barber.id, DAY, at(15, 10));
    expect(after.currentMinutes).toBe(70);
    expect(after.shifts.map((s) => [heure(s.newStartsAt), s.shiftMinutes])).toEqual([['15h10', 70], ['15h40', 70]]);
  });

  it('nouveau clic après un trou : on repart du retard réel (0), pas du chiffre du matin', async () => {
    const { barber } = await seedBarber(db);
    await addAppt(barber.id, 11, 0);
    await addAppt(barber.id, 15, 0);
    await pressDelay(db, { barberId: barber.id, kind: 'plus_20', now: at(11, 5) });
    expect(await pressDelay(db, { barberId: barber.id, kind: 'plus_10', now: at(14, 50) })).toBe(10);
  });
});

describe('RDV déplacé', () => {
  it('la nouvelle heure repart de zéro : plus de décalage annoncé ni de retard client', async () => {
    const { db } = await createTestDb();
    const { barber, number } = await seedBarber(db);
    const [client] = await db.insert(clients).values({ whatsappNumberId: number.id, waId: '33600000009' }).returning();
    const [service] = await db.insert(services).values({ barberId: barber.id, name: 'Coupe', durationMinutes: 30, priceCents: 2000 }).returning();
    const [a] = await db
      .insert(appointments)
      .values({ barberId: barber.id, clientId: client!.id, startsAt: at(14), endsAt: at(14, 30), status: 'confirme', notifiedShiftMinutes: 40, clientLateMinutes: 10, clientLateReportedAt: at(13), clientLateDecision: 'je_le_prends' })
      .returning();
    const res = await rescheduleAppointment(db, { appointmentId: a!.id, clientId: client!.id, serviceId: service!.id, startsAt: at(17), durationMinutes: 30, priceCents: 2000, now: at(13) });
    expect(res.ok).toBe(true);
    const [row] = await db.select().from(appointments);
    expect(row).toMatchObject({ notifiedShiftMinutes: 0, clientLateMinutes: null, clientLateReportedAt: null, clientLateDecision: null, passAfterAppointmentId: null });
  });
});
