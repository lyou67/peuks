/**
 * Liste d'attente de bout en bout : inscription par boutons, offres aux 3 premiers, premier clic
 * gagnant (clics simultanés compris), expiration, 2e vague unique, plafond d'offres, permissions.
 *
 * Karim, mardi 15 déc. 2026, complet. « Marc » a le RDV de 14h, qu'il annule pour libérer la place.
 * « Maintenant » = lundi 14 déc. 9h (Paris), sauf mention contraire. Heures en UTC (hiver : Paris = UTC+1).
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parisDateTime } from '../src/agenda/time.js';
import { appointments, barbers, clients, services, timeBlocks, waitlistEntries, waitlistOffers, whatsappNumbers } from '../src/db/schema.js';
import { offerButtonId } from '../src/reminders/ids.js';
import { enqueueFreedRange, MAX_SLOTS_PER_REMOVED_BLOCK } from '../src/waitlist/offers.js';
import { listWaitlistForBarber, registerEntry } from '../src/waitlist/entries.js';
import { createHarness, type Harness } from './harness.js';

const DAY = '2026-12-15';
const AFTERNOON = { from: new Date('2026-12-15T11:00:00Z'), to: new Date('2026-12-15T16:00:00Z') };
const MIN = 60_000;

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await h.close();
});

/** Remplit toute la journée de mardi (16 RDV de 30 min) sauf le RDV de Marc à 14h, pris par le parcours. */
async function fullTuesdayWithMarcAt14() {
  const marc = h.client('33600000099', 'Marc');
  await h.reserver(marc, 'Coupe', 'Mardi 15 déc.', '14h');
  const [filler] = await h.db.insert(clients).values({ whatsappNumberId: h.karim.number.id, waId: '33600000500', firstName: 'Rempli' }).returning();
  const [coupe] = await h.db.select().from(services).where(and(eq(services.barberId, h.karim.barber.id), eq(services.name, 'Coupe')));
  const starts: Date[] = [];
  for (let m = 10 * 60; m < 13 * 60; m += 30) starts.push(parisDateTime(DAY, m));
  for (let m = 14 * 60; m < 19 * 60; m += 30) if (m !== 14 * 60) starts.push(parisDateTime(DAY, m));
  await h.db.insert(appointments).values(
    starts.map((s) => ({
      barberId: h.karim.barber.id,
      clientId: filler!.id,
      serviceId: coupe!.id,
      startsAt: s,
      endsAt: new Date(s.getTime() + 30 * MIN),
      priceCents: 2000,
      status: 'confirme' as const,
    })),
  );
  return { marc, coupe: coupe! };
}

/** n clients inscrits (barber Karim, mardi après-midi, Coupe), dans l'ordre d'arrivée. */
async function waiting(n: number, opts: { open?: boolean; barberId?: string | null } = {}) {
  const [coupe] = await h.db.select().from(services).where(and(eq(services.barberId, h.karim.barber.id), eq(services.name, 'Coupe')));
  const out: { id: string; waId: string; entryId: string; c: ReturnType<Harness['client']> }[] = [];
  for (let i = 0; i < n; i++) {
    const waId = `3360000010${i}`;
    const [row] = await h.db
      .insert(clients)
      .values({
        whatsappNumberId: h.karim.number.id,
        waId,
        firstName: `Client${i + 1}`,
        lastMessageAt: opts.open ? h.now : new Date(h.now.getTime() - 3 * 24 * 3_600_000),
      })
      .returning();
    const reg = await registerEntry(h.db, {
      clientId: row!.id,
      salonId: h.karim.salon.id,
      barberId: opts.barberId === undefined ? h.karim.barber.id : opts.barberId,
      serviceId: coupe!.id,
      from: AFTERNOON.from,
      to: AFTERNOON.to,
      now: new Date(h.now.getTime() + i * 1000),
    });
    // Ordre d'arrivée net : l'inscription i est plus ancienne que l'inscription i+1.
    await h.db.update(waitlistEntries).set({ createdAt: new Date(h.now.getTime() + i * 1000) }).where(eq(waitlistEntries.id, reg!.id));
    out.push({ id: row!.id, waId, entryId: reg!.id, c: h.client(waId, `Client${i + 1}`) });
  }
  return out;
}

const offers = () => h.db.select().from(waitlistOffers);
const offerOf = async (clientId: string) => (await offers()).find((o) => o.clientId === clientId)!;
const entryStatus = async (id: string) => (await h.db.select().from(waitlistEntries).where(eq(waitlistEntries.id, id)))[0]!.status;

async function marcCancels(marc: ReturnType<Harness['client']>) {
  await marc.texte('Salut');
  await marc.choix('Annuler mon RDV');
  await marc.choix("Oui, j'annule");
}

describe('inscription par boutons (« Me prévenir »)', () => {
  it('barber complet : « Me prévenir 🔔 » dans la liste des jours → jour → plage → c’est noté', async () => {
    await fullTuesdayWithMarcAt14();

    const lea = h.client('33600000200', 'Léa');
    await lea.texte('Salut');
    await lea.choix('Coupe');
    expect(lea.titles()).toContain('Me prévenir 🔔');
    await lea.choix('Me prévenir 🔔');
    expect(lea.titles()).toContain('Mardi 15 déc.');
    await lea.choix('Mardi 15 déc.');
    expect(lea.titles()).toEqual(['Matin', 'Après-midi', 'Soir']);
    await lea.choix('Après-midi');

    const [entry] = await h.db.select().from(waitlistEntries);
    expect(entry).toMatchObject({ status: 'active', barberId: h.karim.barber.id });
    expect(entry!.wantedFrom.toISOString()).toBe(AFTERNOON.from.toISOString());
    expect(entry!.expiresAt.toISOString()).toBe(AFTERNOON.to.toISOString());
    expect(lea.body()).toContain("C'est noté ✅");

    // Se réinscrire deux fois ne double pas l'inscription.
    await lea.texte('Salut');
    await lea.choix('Coupe');
    await lea.choix('Me prévenir 🔔');
    await lea.choix('Mardi 15 déc.');
    await lea.choix('Après-midi');
    expect(await h.db.select().from(waitlistEntries)).toHaveLength(1);
    expect(lea.body()).toContain("C'est déjà noté ✅");
  });

  it('pas de « Me prévenir » quand le barber n’est pas complet', async () => {
    const lea = h.client('33600000200', 'Léa');
    await lea.texte('Salut');
    await lea.choix('Coupe');
    expect(lea.titles()).not.toContain('Me prévenir 🔔');
  });
});

describe('offres de place libérée', () => {
  it('3 premiers inscrits en même temps (modèle si fenêtre fermée), jamais les suivants ; les inscriptions passent « proposee »', async () => {
    const { marc } = await fullTuesdayWithMarcAt14();
    const w = await waiting(5);
    await marcCancels(marc);
    await h.run();

    const sent = await offers();
    expect(sent).toHaveLength(3);
    expect(sent.every((o) => o.wave === 1 && o.status === 'envoyee')).toBe(true);
    expect(new Set(sent.map((o) => o.clientId))).toEqual(new Set(w.slice(0, 3).map((x) => x.id)));
    for (const x of w.slice(0, 3)) {
      const last = x.c.last();
      expect(last.type).toBe('template');
      expect((last.template as { name: string }).name).toBe('peuks_place_liberee');
      expect(await entryStatus(x.entryId)).toBe('proposee');
    }
    expect(w[3]!.c.sent()).toHaveLength(0);
    expect(w[4]!.c.sent()).toHaveLength(0);
  });

  it('fenêtre ouverte → message libre (gratuit), pas de modèle', async () => {
    const { marc } = await fullTuesdayWithMarcAt14();
    const w = await waiting(1, { open: true });
    await marcCancels(marc);
    await h.run();
    const last = w[0]!.c.last();
    expect(last.type).toBe('interactive');
    expect(w[0]!.c.titles()).toEqual(['Je la prends']);
  });

  it('celui qui annule ne reçoit pas l’offre de sa propre place', async () => {
    const { marc } = await fullTuesdayWithMarcAt14();
    const [row] = await h.db.select().from(clients).where(eq(clients.waId, '33600000099'));
    const [coupe] = await h.db.select().from(services).where(eq(services.name, 'Coupe'));
    await registerEntry(h.db, { clientId: row!.id, salonId: h.karim.salon.id, barberId: h.karim.barber.id, serviceId: coupe!.id, ...AFTERNOON, now: h.now });
    await marcCancels(marc);
    await h.run();
    expect(await offers()).toHaveLength(0);
  });

  it('le premier qui clique prend la place : RDV créé, les autres reçoivent « déjà pris, tu restes sur la liste »', async () => {
    const { marc } = await fullTuesdayWithMarcAt14();
    const w = await waiting(3);
    await marcCancels(marc);
    await h.run();

    const o1 = await offerOf(w[0]!.id);
    await w[0]!.c.pressId(offerButtonId(o1.id), 'Je la prends');
    const [appt] = await h.appointmentsOf(w[0]!.waId);
    expect(appt).toMatchObject({ status: 'confirme', source: 'liste_attente' });
    expect(appt!.startsAt.toISOString()).toBe('2026-12-15T13:00:00.000Z');
    expect(w[0]!.c.body()).toContain('14h');
    expect(await entryStatus(w[0]!.entryId)).toBe('servie');
    expect((await offerOf(w[0]!.id)).status).toBe('prise');

    // Le 2e arrive trop tard.
    const o2 = await offerOf(w[1]!.id);
    expect(o2.status).toBe('perdue');
    await w[1]!.c.pressId(offerButtonId(o2.id), 'Je la prends');
    expect(w[1]!.c.body()).toBe("Aïe, cette place vient d'être prise 😕\nTu restes sur la liste d'attente : je te préviens si une autre se libère.");
    expect(await h.appointmentsOf(w[1]!.waId)).toHaveLength(0);
    // … et reste sur la liste.
    expect(await entryStatus(w[1]!.entryId)).toBe('active');
    expect(await entryStatus(w[2]!.entryId)).toBe('active');
  });

  it('clics SIMULTANÉS : un seul RDV, l’autre est refusé proprement (contrainte d’exclusion)', async () => {
    const { marc } = await fullTuesdayWithMarcAt14();
    const w = await waiting(3);
    await marcCancels(marc);
    await h.run();
    const ids = await Promise.all(w.map(async (x) => offerButtonId((await offerOf(x.id)).id)));
    await h.post(...w.map((x, i) => x.c.clickId(ids[i]!, 'Je la prends')));

    const atSlot = await h.db
      .select()
      .from(appointments)
      .where(and(eq(appointments.barberId, h.karim.barber.id), eq(appointments.startsAt, new Date('2026-12-15T13:00:00Z')), eq(appointments.status, 'confirme')));
    expect(atSlot).toHaveLength(1);
    const statuses = (await offers()).map((o) => o.status).sort();
    expect(statuses).toEqual(['perdue', 'perdue', 'prise']);
    // Les deux perdants sont toujours sur la liste.
    const entries = await h.db.select().from(waitlistEntries);
    expect(entries.map((e) => e.status).sort()).toEqual(['active', 'active', 'servie']);
  });

  it('double clic du MÊME client : un seul RDV, pas de message en double', async () => {
    const { marc } = await fullTuesdayWithMarcAt14();
    const w = await waiting(1);
    await marcCancels(marc);
    await h.run();
    const id = offerButtonId((await offerOf(w[0]!.id)).id);
    await h.post(w[0]!.c.clickId(id), w[0]!.c.clickId(id));
    expect(await h.appointmentsOf(w[0]!.waId)).toHaveLength(1);
  });

  it('offre non cliquée dans les 30 min : « Cette offre a expiré », le client reste sur la liste', async () => {
    const { marc } = await fullTuesdayWithMarcAt14();
    const w = await waiting(1);
    await marcCancels(marc);
    await h.run();
    const id = offerButtonId((await offerOf(w[0]!.id)).id);
    await h.at(new Date(h.now.getTime() + 31 * MIN));
    expect((await offerOf(w[0]!.id)).status).toBe('expiree');
    expect(await entryStatus(w[0]!.entryId)).toBe('active');
    await w[0]!.c.pressId(id, 'Je la prends');
    expect(w[0]!.c.body()).toContain('Cette offre a expiré');
    expect(await h.appointmentsOf(w[0]!.waId)).toHaveLength(0);
  });
});

describe('2e vague', () => {
  it('à la fin des 30 min : une 2e vague vers les 3 suivants, une seule fois, jamais de 3e ; 6 offres au plus', async () => {
    const { marc } = await fullTuesdayWithMarcAt14();
    const w = await waiting(9);
    await marcCancels(marc);
    await h.run();
    expect(await offers()).toHaveLength(3);

    await h.at(new Date(h.now.getTime() + 31 * MIN));
    const all = await offers();
    expect(all).toHaveLength(6);
    expect(all.filter((o) => o.wave === 2).map((o) => o.clientId).sort()).toEqual(w.slice(3, 6).map((x) => x.id).sort());
    // Jamais deux offres au même client pour le même créneau.
    expect(new Set(all.map((o) => o.clientId)).size).toBe(6);

    await h.at(new Date(h.now.getTime() + 31 * MIN));
    await h.at(new Date(h.now.getTime() + 31 * MIN));
    expect(await offers()).toHaveLength(6); // pas de 3e vague
    expect(w[6]!.c.sent()).toHaveLength(0);
    expect(w[8]!.c.sent()).toHaveLength(0);
  });

  it('pas de 2e vague si le RDV commence dans moins de 2 h', async () => {
    const { marc } = await fullTuesdayWithMarcAt14();
    const w = await waiting(5);
    h.setNow('2026-12-15T11:00:00Z'); // mardi 12h, RDV à 14h : 2 h pile
    await marcCancels(marc);
    await h.run();
    expect(await offers()).toHaveLength(3);
    await h.at('2026-12-15T11:31:00Z'); // 1h29 avant le RDV
    expect(await offers()).toHaveLength(3);
    expect(w[3]!.c.sent()).toHaveLength(0);
  });

  it('pas de 2e vague si quelqu’un a pris la place entre-temps', async () => {
    const { marc } = await fullTuesdayWithMarcAt14();
    const w = await waiting(6);
    await marcCancels(marc);
    await h.run();
    await w[0]!.c.pressId(offerButtonId((await offerOf(w[0]!.id)).id), 'Je la prends');
    await h.at(new Date(h.now.getTime() + 31 * MIN));
    expect(await offers()).toHaveLength(3);
    expect(w[3]!.c.sent()).toHaveLength(0);
  });
});

describe('expiration de l’inscription', () => {
  it('l’inscription expire après la plage demandée : plus d’offre', async () => {
    const { marc } = await fullTuesdayWithMarcAt14();
    const w = await waiting(1);
    h.setNow('2026-12-15T10:30:00Z'); // mardi 11h30
    await marcCancels(marc);
    await h.at('2026-12-15T16:00:00Z'); // la plage (12h-17h) est finie
    expect(await entryStatus(w[0]!.entryId)).toBe('expiree');
    expect((await offers()).filter((o) => o.status === 'envoyee')).toHaveLength(0);
  });

  it('une inscription hors de l’heure libérée ne reçoit rien (matin ≠ 14h)', async () => {
    const { marc } = await fullTuesdayWithMarcAt14();
    const [row] = await h.db.insert(clients).values({ whatsappNumberId: h.karim.number.id, waId: '33600000300', firstName: 'Matinal' }).returning();
    await registerEntry(h.db, {
      clientId: row!.id, salonId: h.karim.salon.id, barberId: h.karim.barber.id, serviceId: null,
      from: new Date('2026-12-14T23:00:00Z'), to: new Date('2026-12-15T11:00:00Z'), now: h.now,
    });
    await marcCancels(marc);
    await h.run();
    expect(await offers()).toHaveLength(0);
  });
});

describe('plafond des offres et blocage retiré', () => {
  it('au plus 6 offres par créneau libéré (2 vagues de 3), même avec 10 inscrits', async () => {
    const { marc } = await fullTuesdayWithMarcAt14();
    await waiting(10);
    await marcCancels(marc);
    await h.run();
    await h.at(new Date(h.now.getTime() + 31 * MIN));
    await h.at(new Date(h.now.getTime() + 62 * MIN));
    expect((await offers()).length).toBeLessThanOrEqual(6);
  });

  it('blocage retiré : au plus 5 créneaux sont proposés', async () => {
    const [block] = await h.db
      .insert(timeBlocks)
      .values({ barberId: h.karim.barber.id, kind: 'bloque', startsAt: parisDateTime('2026-12-16', 10 * 60), endsAt: parisDateTime('2026-12-16', 13 * 60), reason: 'test' })
      .returning();
    await h.db.delete(timeBlocks).where(eq(timeBlocks.id, block!.id));
    const n = await enqueueFreedRange(h.db, { barberId: h.karim.barber.id, blockId: block!.id, start: block!.startsAt, end: block!.endsAt, now: h.now });
    expect(n).toBe(MAX_SLOTS_PER_REMOVED_BLOCK);
    const jobs = await h.jobsOf('place_liberee');
    expect(jobs).toHaveLength(MAX_SLOTS_PER_REMOVED_BLOCK);
    // Les places proposées ne se chevauchent pas (la plus courte prestation dure 20 min).
    const starts = jobs.map((j) => Date.parse((j.payload as { startsAt: string }).startsAt)).sort((a, b) => a - b);
    for (let i = 1; i < starts.length; i++) expect(starts[i]! - starts[i - 1]!).toBeGreaterThanOrEqual(20 * MIN);
  });
});

describe('permissions : l’écran barber', () => {
  it('un loueur ne voit que SES inscriptions ; « peu importe » d’un client de Karim ne lui apparaît pas', async () => {
    const [yanis] = await h.db.insert(barbers).values({ salonId: h.karim.salon.id, firstName: 'Yanis', status: 'loueur' }).returning();
    await h.db.insert(whatsappNumbers).values({ phoneNumberId: 'yanis-number', displayPhoneNumber: '+1 555 000 0001', barberId: yanis!.id, kind: 'test' });
    await waiting(1, { barberId: null }); // client de Karim, « peu importe le barber »

    const range = { from: new Date('2026-12-15T00:00:00Z'), to: new Date('2026-12-16T00:00:00Z'), now: h.now };
    const karimLines = await listWaitlistForBarber(h.db, { barberId: h.karim.barber.id, ...range });
    const yanisLines = await listWaitlistForBarber(h.db, { barberId: yanis!.id, ...range });
    expect(karimLines).toHaveLength(1);
    expect(karimLines[0]).toMatchObject({ clientFirstName: 'Client1', anyBarber: true });
    expect(yanisLines).toHaveLength(0);
  });
});
