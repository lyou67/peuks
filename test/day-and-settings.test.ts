import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { findDaySlots } from '../src/agenda/availability.js';
import { blockRange, declareImprevu, markImprevuNotified, occupancy, setAttendance } from '../src/agenda/day.js';
import { checkSalonProfile, checkService, parsePrice, parseRanges } from '../src/agenda/settings.js';
import { parisDateTime } from '../src/agenda/time.js';
import type { Db } from '../src/db/client.js';
import { appointments, clients, workingHours } from '../src/db/schema.js';
import type { Principal } from '../src/web/access.js';
import {
  canEditRenterProfile,
  canEditSalon,
  canEditSchedule,
  canManageMember,
  canOperateDay,
  canViewAgenda,
  canViewOccupancy,
  type TargetBarber,
} from '../src/web/permissions.js';
import { createTestDb, seedBarber } from './helpers.js';

const DAY = '2026-12-19';
const at = (h: number, m = 0) => parisDateTime(DAY, h * 60 + m);

describe('permissions salon / loueur', () => {
  const salarie: TargetBarber = { id: 's', salonId: 'A', status: 'salarie' };
  const loueur: TargetBarber = { id: 'l', salonId: 'A', status: 'loueur' };
  const ailleurs: TargetBarber = { id: 'x', salonId: 'B', status: 'salarie' };
  const gerant: Principal = { linkId: '1', role: 'gerant', salonId: 'A', barberId: null, managerBarberId: null, cuts: false };
  const moiSalarie: Principal = { linkId: '2', role: 'barber', salonId: 'A', barberId: 's', managerBarberId: null, cuts: false };
  const moiLoueur: Principal = { linkId: '3', role: 'barber', salonId: 'A', barberId: 'l', managerBarberId: null, cuts: false };

  it('le gérant ne voit ni ne modifie RIEN de l’agenda d’un loueur, seulement son occupation', () => {
    for (const f of [canViewAgenda, canOperateDay, canEditSchedule, canEditRenterProfile, canManageMember]) {
      expect(f(gerant, loueur)).toBe(false);
    }
    expect(canViewOccupancy(gerant, loueur)).toBe(true);
  });

  it('le gérant règle tout pour un salarié de SON salon, rien ailleurs', () => {
    for (const f of [canViewAgenda, canOperateDay, canEditSchedule, canManageMember]) {
      expect(f(gerant, salarie)).toBe(true);
      expect(f(gerant, ailleurs)).toBe(false);
    }
    expect(canEditSalon(gerant, 'A')).toBe(true);
    expect(canEditSalon(gerant, 'B')).toBe(false);
  });

  it('un salarié gère sa journée, mais pas ses horaires ni ses prix', () => {
    expect(canOperateDay(moiSalarie, salarie)).toBe(true);
    expect(canEditSchedule(moiSalarie, salarie)).toBe(false);
    expect(canEditRenterProfile(moiSalarie, salarie)).toBe(false);
    expect(canViewAgenda(moiSalarie, loueur)).toBe(false);
    expect(canEditSalon(moiSalarie, 'A')).toBe(false);
  });

  it('un loueur règle tout chez lui, et seulement chez lui', () => {
    expect(canEditSchedule(moiLoueur, loueur)).toBe(true);
    expect(canEditRenterProfile(moiLoueur, loueur)).toBe(true);
    expect(canViewAgenda(moiLoueur, salarie)).toBe(false);
    expect(canManageMember(moiLoueur, loueur)).toBe(false);
  });
});

describe('saisies de l’écran', () => {
  it('horaires : plages avec pause, formats courants, erreurs claires', () => {
    expect(parseRanges('10h-13h, 14h-19h')).toEqual({ ok: true, value: [{ start: '10:00', end: '13:00' }, { start: '14:00', end: '19:00' }] });
    expect(parseRanges('10:00 - 12:30 et 14h - 19h')).toEqual({ ok: true, value: [{ start: '10:00', end: '12:30' }, { start: '14:00', end: '19:00' }] });
    expect(parseRanges('  ')).toEqual({ ok: true, value: [] });
    expect(parseRanges('14h-13h').ok).toBe(false);
    expect(parseRanges('10h-14h, 13h-19h').ok).toBe(false);
    expect(parseRanges('n’importe quoi').ok).toBe(false);
  });

  it('prestations : nom de 24 caractères max, durée par 5 min, prix en euros', () => {
    expect(parsePrice('20')).toBe(2000);
    expect(parsePrice('20,5')).toBe(2050);
    expect(parsePrice('20.50 €')).toBe(2050);
    expect(parsePrice('-3')).toBeNull();
    expect(checkService('Coupe + barbe', '45', '25')).toEqual({ ok: true, value: { name: 'Coupe + barbe', durationMinutes: 45, priceCents: 2500 } });
    expect(checkService('Un nom beaucoup trop long pour WhatsApp', '30', '20').ok).toBe(false);
    expect(checkService('Coupe', '33', '20').ok).toBe(false);
  });

  it('fiche du salon : longueurs plafonnées, lien d’avis en https', () => {
    expect(checkSalonProfile({ adresse: 'x'.repeat(151) }).ok).toBe(false);
    expect(checkSalonProfile({ avis: 'http://g.page/x' }).ok).toBe(false);
    expect(checkSalonProfile({ age: '18' }).ok).toBe(false);
    const ok = checkSalonProfile({ adresse: ' 12 rue X ', avis: 'https://g.page/x', ps_avis: 'on' });
    expect(ok.ok && ok.value.address).toBe('12 rue X');
    expect(ok.ok && ok.value.reviewPsEnabled).toBe(true);
  });
});

describe('journée du barber en base', () => {
  let db: Db;
  let barberId: string;
  let numberId: string;

  beforeEach(async () => {
    ({ db } = await createTestDb());
    const s = await seedBarber(db);
    barberId = s.barber.id;
    numberId = s.number.id;
    await db.insert(workingHours).values([
      { barberId, weekday: 6, startTime: '10:00', endTime: '13:00' },
      { barberId, weekday: 6, startTime: '14:00', endTime: '19:00' },
    ]);
  });

  async function addAppt(h: number, m = 0, minutes = 30, waId = '33600000001') {
    const [c] = await db.insert(clients).values({ whatsappNumberId: numberId, waId, firstName: 'Sami' }).onConflictDoNothing().returning();
    const clientId = c?.id ?? (await db.select().from(clients).where(eq(clients.waId, waId)))[0]!.id;
    const [row] = await db
      .insert(appointments)
      .values({ barberId, clientId, startsAt: at(h, m), endsAt: new Date(at(h, m).getTime() + minutes * 60_000), status: 'confirme' })
      .returning();
    return row!;
  }

  it('bloquer un créneau est refusé s’il y a déjà un RDV, accepté sinon (et retire les créneaux)', async () => {
    await addAppt(15);
    expect(await blockRange(db, { barberId, kind: 'bloque', start: at(14, 30), end: at(15, 30) })).toEqual({ ok: false, reason: 'rdv_existants', count: 1 });
    expect(await blockRange(db, { barberId, kind: 'bloque', start: at(16), end: at(17) })).toEqual({ ok: true });
    const slots = await findDaySlots(db, { barber: { id: barberId, slotStepMinutes: 30, minBookingNoticeMinutes: 0 }, durationMinutes: 30, now: at(9) }, DAY);
    expect(slots.some((s) => s >= at(16) && s < at(17))).toBe(false);
  });

  it('imprévu : la plage est fermée, le RDV reste valable jusqu’à « prévenu », qui l’annule', async () => {
    const a = await addAppt(15);
    expect(await declareImprevu(db, { barberId, start: at(14), end: at(19) })).toEqual({ ok: true, affected: 1 });
    expect((await db.select().from(appointments).where(eq(appointments.id, a.id)))[0]!.status).toBe('confirme');
    expect(await markImprevuNotified(db, { barberId, appointmentId: a.id })).toBe(true);
    const [after] = await db.select().from(appointments).where(eq(appointments.id, a.id));
    expect(after!.status).toBe('annule');
    expect(after!.cancelledBy).toBe('barber');
    expect(after!.imprevuNotifiedAt).not.toBeNull();
  });

  it('« prévenu » refusé pour un RDV hors imprévu', async () => {
    const a = await addAppt(11);
    await declareImprevu(db, { barberId, start: at(14), end: at(19) });
    expect(await markImprevuNotified(db, { barberId, appointmentId: a.id })).toBe(false);
  });

  it('venu / lapin : seulement après l’heure, compteurs du client à jour, correction possible', async () => {
    const a = await addAppt(15);
    expect(await setAttendance(db, { barberId, appointmentId: a.id, outcome: 'honore', now: at(14) })).toBe('trop_tot');
    expect(await setAttendance(db, { barberId, appointmentId: a.id, outcome: 'honore', now: at(15, 10) })).toBe('ok');
    let [c] = await db.select().from(clients);
    expect([c!.honoredCount, c!.noShowCount]).toEqual([1, 0]);
    expect(await setAttendance(db, { barberId, appointmentId: a.id, outcome: 'lapin', now: at(15, 10) })).toBe('ok');
    [c] = await db.select().from(clients);
    expect([c!.honoredCount, c!.noShowCount]).toEqual([0, 1]);
  });

  it('occupation : minutes réservées sur minutes ouvertes (blocages déduits)', async () => {
    await addAppt(10, 0, 60);
    await blockRange(db, { barberId, kind: 'bloque', start: at(14), end: at(16) });
    // Ouvert : 3h + 5h − 2h bloquées = 6h ; réservé : 1h.
    expect(await occupancy(db, { barberId, fromDay: DAY, days: 1 })).toEqual({ openMinutes: 360, bookedMinutes: 60, percent: 17 });
  });
});
