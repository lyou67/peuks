/**
 * RDV ajouté à la main par le barber, puis déplacé ou annulé.
 * Lundi 14 décembre 2026, 9h ; les RDV sont pris le mardi 15.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { blockRange, loadPlanning, occupancyBetween, setAttendance } from '../src/agenda/day.js';
import { loadDayDelay, pressDelay } from '../src/agenda/delays.js';
import { addManualAppointment, cancelByBarber, listPendingChanges, markChangeNotified, moveByBarber } from '../src/agenda/manual.js';
import { parisDateTime } from '../src/agenda/time.js';
import { appointments, barbers, clients, services, waitlistEntries, whatsappNumbers } from '../src/db/schema.js';
import { loadFigures } from '../src/summary/figures.js';
import { createHarness, type Harness } from './harness.js';

const DAY = '2026-12-15';
const at = (h: number, m = 0, day = DAY) => parisDateTime(day, h * 60 + m);
const SAMI = '33600000001';
const EVER = { from: new Date(0), to: new Date('2100-01-01T00:00:00Z') };

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await h.close();
});

const coupe = async (barberId = h.karim.barber.id) => {
  const [s] = await h.db.select().from(services).where(and(eq(services.barberId, barberId), eq(services.name, 'Coupe')));
  return s!;
};

async function add(startsAt: Date, opts: { phone?: string | null; name?: string; barberId?: string; serviceId?: string } = {}) {
  const barberId = opts.barberId ?? h.karim.barber.id;
  return addManualAppointment(h.db, {
    barberId,
    serviceId: opts.serviceId ?? (await coupe()).id,
    startsAt,
    firstName: opts.name ?? 'Momo',
    phone: opts.phone ?? null,
    now: h.now,
  });
}

async function added(startsAt: Date, opts: Parameters<typeof add>[1] = {}) {
  const r = await add(startsAt, opts);
  if (!r.ok) throw new Error(`refusé : ${r.reason}`);
  return r;
}

const appt = async (id: string) => (await h.db.select().from(appointments).where(eq(appointments.id, id)))[0]!;
const change = (id: string) => ({ barberId: h.karim.barber.id, appointmentId: id, now: h.now, groupingSeconds: 120 });
const pending = () => listPendingChanges(h.db, { barberId: h.karim.barber.id, now: h.now });
const later = (seconds: number) => h.at(new Date(h.now.getTime() + seconds * 1000));
const sami = () => h.client(SAMI, 'Sami');
/** Sami a déjà écrit au numéro de Karim. */
async function known() {
  const c = sami();
  await c.texte('Salut');
  return c;
}

describe('ajout', () => {
  it('sans numéro : sur le planning, « pas de rappel », aucun message, jamais', async () => {
    const r = await added(at(14));
    expect(r.linked).toBe(false);
    const { appts } = await loadPlanning(h.db, h.karim.barber.id, DAY);
    expect(appts).toMatchObject([{ clientFirstName: 'Momo', clientWaId: null, manual: true, noWhatsApp: true, status: 'confirme' }]);
    await h.at('2026-12-14T17:00:00Z'); // heure du rappel de la veille
    await h.at('2026-12-15T07:00:00Z'); // heure du message de 10h
    expect(h.meta.sent).toHaveLength(0);
    expect((await appt(r.appointmentId)).status).toBe('confirme');
  });

  it('numéro d’un client qui n’a jamais écrit : gardé pour le barber, aucun message', async () => {
    const r = await added(at(14), { phone: SAMI });
    expect(r.linked).toBe(false);
    expect(await appt(r.appointmentId)).toMatchObject({ clientId: null, manualPhone: SAMI, source: 'barber' });
    await h.at('2026-12-14T17:00:00Z');
    expect(h.meta.sent).toHaveLength(0);
  });

  it('numéro d’un client qui a déjà écrit : relié, rappel la veille, numéro non recopié', async () => {
    const c = await known();
    const r = await added(at(14), { phone: SAMI });
    expect(r.linked).toBe(true);
    expect((await appt(r.appointmentId)).manualPhone).toBeNull();
    const before = c.sent().length;
    await h.at('2026-12-14T17:00:00Z');
    expect(c.sent().length).toBe(before + 1);
    expect(c.titles()).toEqual(['Je viens', "J'annule"]);
  });

  it('il écrit pour la première fois après : ses RDV sont reliés, et il reçoit la phrase d’information', async () => {
    const r = await added(at(14), { phone: SAMI });
    const c = await known();
    expect(c.body()).toContain('On garde ton numéro et ton prénom');
    expect(c.titles()).toContain('Modifier mon RDV');
    const a = await appt(r.appointmentId);
    expect(a.manualPhone).toBeNull();
    expect(a.clientId).toBe((await h.clientRow(SAMI)).id);
    expect(a.manualFirstName).toBe('Momo');
  });

  it('contact exclu : jamais relié, jamais prévenu', async () => {
    await known();
    await h.db.update(clients).set({ excluded: true }).where(eq(clients.waId, SAMI));
    expect((await added(at(14), { phone: SAMI })).linked).toBe(false);
  });

  it('loueur : seuls les clients de SON numéro sont reliés, pas ceux du numéro du salon', async () => {
    const [l] = await h.db.insert(barbers).values({ salonId: h.karim.salon.id, firstName: 'Yanis', status: 'loueur' }).returning();
    const [s] = await h.db.insert(services).values({ barberId: l!.id, name: 'Coupe', durationMinutes: 30, priceCents: 2000 }).returning();
    const [salonNumber] = await h.db
      .insert(whatsappNumbers)
      .values({ phoneNumberId: '333', displayPhoneNumber: '+33 7 00 00 00 00', salonId: h.karim.salon.id, kind: 'test' })
      .returning();
    await h.db.insert(clients).values({ whatsappNumberId: salonNumber!.id, waId: SAMI, firstName: 'Sami' });
    expect((await added(at(14), { phone: SAMI, barberId: l!.id, serviceId: s!.id })).linked).toBe(false);
    expect((await added(at(14), { phone: SAMI })).linked).toBe(true);
  });

  it('pas de double réservation, dans les deux sens ; créneau bloqué et jour passé refusés', async () => {
    const c = sami();
    await h.reserver(c, 'Coupe', 'Mardi 15 déc.', '14h');
    expect(await add(at(14, 15))).toEqual({ ok: false, reason: 'pris' });
    await added(at(10));
    const other = h.client('33600000002', 'Ali');
    await other.texte('Salut');
    await other.choix('Coupe');
    await other.choix('Mardi 15 déc.');
    expect(other.titles()).not.toContain('10h');
    await blockRange(h.db, { barberId: h.karim.barber.id, kind: 'bloque', start: at(16), end: at(17) });
    expect(await add(at(16, 30))).toEqual({ ok: false, reason: 'bloque' });
    expect(await add(at(10, 0, '2026-12-13'))).toEqual({ ok: false, reason: 'date' });
  });

  it('pas de délai minimum : plus tôt dans la journée et hors des horaires acceptés', async () => {
    await h.db.update(barbers).set({ minBookingNoticeMinutes: 1440 }).where(eq(barbers.id, h.karim.barber.id));
    h.setNow('2026-12-15T13:00:00Z'); // mardi 14h
    await added(at(11));
    await added(at(14));
    await added(at(21));
    expect((await add(at(15), { name: '  ' })).ok).toBe(false);
  });

  it('compte dans les retards et l’occupation, pas dans « RDV pris par Peuks » ; « Lapin » possible', async () => {
    const r = await added(at(14));
    await added(at(14, 30), { name: 'Ilies' });
    h.setNow('2026-12-15T13:05:00Z'); // 14h05
    await pressDelay(h.db, { barberId: h.karim.barber.id, kind: 'plus_20', now: h.now });
    const delay = await loadDayDelay(h.db, h.karim.barber.id, DAY, h.now);
    expect(delay.shifts.map((s) => s.shiftMinutes)).toEqual([20, 20]);
    await later(600);
    expect(h.meta.sent).toHaveLength(0);
    const occupancy = await occupancyBetween(h.db, { barberId: h.karim.barber.id, from: at(0), to: at(23, 59) });
    expect(JSON.stringify(occupancy)).toContain('60');
    const figures = await loadFigures(h.db, { barberIds: [h.karim.barber.id], period: EVER, lateCancelHours: 3 });
    expect(figures.rdv).toBe(0);
    expect(await setAttendance(h.db, { barberId: h.karim.barber.id, appointmentId: r.appointmentId, outcome: 'lapin', now: h.now })).toBe('ok');
  });
});

describe('annulation par le barber', () => {
  it('fenêtre ouverte : message libre après 2 min, place proposée à la liste d’attente, pas d’annulation tardive', async () => {
    const c = await known();
    const r = await added(at(14), { phone: SAMI });
    const ali = h.client('33600000002', 'Ali');
    await ali.texte('Salut');
    const row = await h.clientRow('33600000002');
    await h.db.insert(waitlistEntries).values({
      clientId: row.id,
      salonId: h.karim.salon.id,
      barberId: h.karim.barber.id,
      wantedFrom: at(14),
      wantedTo: at(19),
      expiresAt: at(19),
    });
    const before = c.sent().length;
    expect(await cancelByBarber(h.db, change(r.appointmentId))).toEqual({ ok: true });
    await h.run();
    expect(c.sent().length).toBe(before); // regroupement
    expect(ali.titles()).toContain('Je la prends');
    await later(121);
    expect(c.body()).toContain('ne peut pas te prendre mardi 15 déc. à 14h');
    expect(c.titles()).toEqual(['Reprendre RDV']);
    expect(await appt(r.appointmentId)).toMatchObject({ status: 'annule', cancelledBy: 'barber' });
    expect((await h.clientRow(SAMI)).lateCancelCount).toBe(0);
    expect(await pending()).toEqual([]);
    await c.choix('Reprendre RDV');
    expect(c.titles()).toContain('Coupe');
  });

  it('fenêtre fermée : le modèle « imprévu » part', async () => {
    await known();
    const r = await added(at(14), { phone: SAMI });
    await h.closeWindow(SAMI);
    await cancelByBarber(h.db, change(r.appointmentId));
    await later(121);
    expect(sami().last().type).toBe('template');
    expect(sami().body()).toContain('peuks_imprevu');
    expect(await pending()).toEqual([]);
  });

  it('sans WhatsApp : « À prévenir toi-même », jusqu’à « J’ai prévenu »', async () => {
    const r = await added(at(14), { phone: SAMI });
    await cancelByBarber(h.db, change(r.appointmentId));
    await later(121);
    expect(h.meta.sent).toHaveLength(0);
    expect(await pending()).toMatchObject([{ kind: 'annule', clientFirstName: 'Momo', clientWaId: SAMI, from: at(14) }]);
    expect(await markChangeNotified(h.db, { barberId: h.karim.barber.id, appointmentId: r.appointmentId, now: h.now })).toBe(true);
    expect(await pending()).toEqual([]);
  });

  it('seuls les RDV saisis à la main se déplacent ou s’annulent ici', async () => {
    await h.reserver(sami(), 'Coupe', 'Mardi 15 déc.', '14h');
    const [a] = await h.appointmentsOf(SAMI);
    expect(await cancelByBarber(h.db, change(a!.id))).toEqual({ ok: false, reason: 'introuvable' });
  });
});

describe('déplacement par le barber', () => {
  it('fenêtre ouverte : message libre, rappel reprogrammé à la nouvelle date, ancienne place libre', async () => {
    const c = await known();
    const r = await added(at(14), { phone: SAMI });
    expect(await moveByBarber(h.db, { ...change(r.appointmentId), startsAt: at(14, 0, '2026-12-18') })).toEqual({ ok: true });
    await later(121);
    expect(c.body()).toContain('du mardi 15 déc. à 14h au vendredi 18 déc. à 14h');
    expect(c.titles()).toEqual(['Modifier', 'Annuler']);
    expect(await pending()).toEqual([]);
    await added(at(14), { name: 'Ilies' }); // l'ancien créneau est de nouveau libre
    const sent = c.sent().length;
    await h.at('2026-12-14T17:00:00Z'); // ancien rappel : ignoré
    expect(c.sent().length).toBe(sent);
    await h.at('2026-12-17T17:00:00Z'); // nouveau rappel, la veille du vendredi
    expect(c.sent().length).toBe(sent + 1);
    expect(c.titles()).toEqual(['Je viens', "J'annule"]);
  });

  it('fenêtre fermée : rien ne part, au barber de prévenir', async () => {
    const c = await known();
    const r = await added(at(14), { phone: SAMI });
    await h.closeWindow(SAMI);
    const sent = c.sent().length;
    await moveByBarber(h.db, { ...change(r.appointmentId), startsAt: at(16) });
    await later(121);
    expect(c.sent().length).toBe(sent);
    expect(await pending()).toMatchObject([{ kind: 'deplace', from: at(14), startsAt: at(16) }]);
  });

  it('erreur corrigée tout de suite (aller puis retour) : le client ne reçoit rien', async () => {
    const c = await known();
    const r = await added(at(14), { phone: SAMI });
    const sent = c.sent().length;
    await moveByBarber(h.db, { ...change(r.appointmentId), startsAt: at(16) });
    await later(30);
    await moveByBarber(h.db, { ...change(r.appointmentId), startsAt: at(14) });
    await later(300);
    expect(c.sent().length).toBe(sent);
    expect(await pending()).toEqual([]);
  });

  it('deux déplacements de suite : un seul message, depuis l’heure que le client connaît', async () => {
    const c = await known();
    const r = await added(at(14), { phone: SAMI });
    const sent = c.sent().length;
    await moveByBarber(h.db, { ...change(r.appointmentId), startsAt: at(15) });
    await later(30);
    await moveByBarber(h.db, { ...change(r.appointmentId), startsAt: at(16) });
    await later(300);
    expect(c.sent().length).toBe(sent + 1);
    expect(c.body()).toContain('du mardi 15 déc. à 14h au mardi 15 déc. à 16h');
  });

  it('vers un créneau pris ou bloqué : refusé, rien ne change', async () => {
    const r = await added(at(14));
    await added(at(16), { name: 'Ilies' });
    expect(await moveByBarber(h.db, { ...change(r.appointmentId), startsAt: at(16) })).toEqual({ ok: false, reason: 'pris' });
    expect((await appt(r.appointmentId)).startsAt).toEqual(at(14));
  });
});
