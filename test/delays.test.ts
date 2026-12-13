import { beforeEach, describe, expect, it } from 'vitest';
import { applyDelayKind, computeShifts, effectiveDelay, loadDayDelay, markDelayNotified, pressDelay, type DelayAppt } from '../src/agenda/delays.js';
import { parisDateTime } from '../src/agenda/time.js';
import type { Db } from '../src/db/client.js';
import { appointments } from '../src/db/schema.js';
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

describe('cascade des retards (fonction pure)', () => {
  // 14h-14h30, 14h30-15h, 15h-15h30, trou, 16h-16h30
  const day = [appt('a', 14, 0, 30), appt('b', 14, 30, 30), appt('c', 15, 0, 30), appt('d', 16, 0, 30)];

  it('le retard se propage aux RDV qui se suivent', () => {
    const s = computeShifts(day, 20, at(14, 5), at(14, 5));
    expect(s.map((x) => x.shiftMinutes)).toEqual([20, 20, 20, 0]);
    expect(heure(s[1]!.newStartsAt)).toBe('14h50');
  });

  it('un trou dans le planning absorbe le retard', () => {
    const s = computeShifts(day, 40, at(14, 5), at(14, 5));
    // c finit à 16h10 au lieu de 15h30 : d est décalé de 10 seulement.
    expect(s.map((x) => x.shiftMinutes)).toEqual([40, 40, 40, 10]);
    const big = computeShifts(day, 20, at(14, 5), at(14, 5));
    expect(big[3]!.shiftMinutes).toBe(0);
  });

  it('seuls les clients décalés de PLUS de 10 min sont à prévenir (pas celui déjà installé)', () => {
    const ten = computeShifts(day, 10, at(14, 5), at(14, 5));
    expect(ten.some((x) => x.needsNotice)).toBe(false);
    const twenty = computeShifts(day, 20, at(14, 5), at(14, 5));
    // a a commencé à 14h : on ne le prévient pas, il est déjà là.
    expect(twenty.map((x) => x.needsNotice)).toEqual([false, true, true, false]);
  });

  it('un client déjà prévenu n’est jamais rappelé pour venir plus tôt ; au plus « tu peux venir à … »', () => {
    const notified = [appt('a', 14, 0, 30), appt('b', 14, 30, 30, 20)];
    const s = computeShifts(notified, 10, at(14, 5), at(14, 5));
    expect(s[1]!.needsNotice).toBe(false);
    expect(heure(s[1]!.canComeEarlierAt!)).toBe('14h40');
    // Retard qui remonte au-dessus de ce qu'on lui a dit : nouvelle alerte.
    expect(computeShifts(notified, 30, at(14, 5), at(14, 5))[1]!.needsNotice).toBe(true);
  });

  it('le retard réel retombe à 0 une fois le trou passé', () => {
    expect(effectiveDelay(day, 20, at(14, 5), at(14, 10))).toBe(20);
    expect(effectiveDelay(day, 20, at(14, 5), at(15, 45))).toBe(0);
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

  it('nouveau clic après un trou : on repart du retard réel (0), pas du chiffre du matin', async () => {
    const { barber } = await seedBarber(db);
    await addAppt(barber.id, 11, 0);
    await addAppt(barber.id, 15, 0);
    await pressDelay(db, { barberId: barber.id, kind: 'plus_20', now: at(11, 5) });
    expect(await pressDelay(db, { barberId: barber.id, kind: 'plus_10', now: at(14, 50) })).toBe(10);
  });
});
