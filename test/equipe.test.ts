/**
 * Numéro du salon : « Avec qui ? ». Karim et Yanis, salariés, sur un seul numéro.
 * Lundi 14 décembre 2026, 9h.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installDemoAgenda } from '../src/db/demo-agenda.js';
import { parisDateTime } from '../src/agenda/time.js';
import { appointments, barbers, services, timeBlocks, waitlistEntries, whatsappNumbers } from '../src/db/schema.js';
import { createHarness, type Harness } from './harness.js';

const DAY = '2026-12-15';
const at = (h: number, m = 0, day = DAY) => parisDateTime(day, h * 60 + m);
const SALON_NUMBER = '333333333';
const SAMI = '33700000001';

let h: Harness;
let karim: string;
let yanis: string;

beforeEach(async () => {
  h = await createHarness();
  karim = h.karim.barber.id;
  const [y] = await h.db.insert(barbers).values({ salonId: h.karim.salon.id, firstName: 'Yanis', status: 'salarie' }).returning();
  yanis = y!.id;
  await installDemoAgenda(h.db, { barberId: yanis, salonId: h.karim.salon.id, today: '2026-12-14', address: '12 rue Oberkampf, 75011 Paris' });
  await h.db
    .insert(whatsappNumbers)
    .values({ phoneNumberId: SALON_NUMBER, displayPhoneNumber: '+33 1 00 00 00 00', salonId: h.karim.salon.id, kind: 'test' });
});
afterEach(async () => {
  await h.close();
});

const sami = () => h.client(SAMI, 'Sami', SALON_NUMBER);
const mine = () => h.appointmentsOf(SAMI);
const busy = (barberId: string, from: Date, to: Date) =>
  h.db.insert(appointments).values({ barberId, startsAt: from, endsAt: to, status: 'confirme', source: 'barber' });

async function bookWith(name: string, heure = '11h') {
  const c = sami();
  await c.texte('Salut');
  await c.choix(c.titles().includes(name) ? name : 'Autre barber');
  if (!c.titles().includes('Coupe')) await c.choix(name);
  await c.choix('Coupe');
  await c.choix('Mardi 15 déc.');
  await c.choix(heure);
  await c.choix('Oui');
}

describe('nouveau client', () => {
  it('liste des barbers et « Peu importe », avec la salutation et l’information RGPD', async () => {
    const c = sami();
    await c.texte('wsh');
    expect(c.body()).toContain('Wesh ! Ici le WhatsApp de Salon Test');
    expect(c.body()).toContain('Avec qui ?');
    expect(c.body()).toContain('dis-le à ton barber');
    expect(c.titles()).toEqual(expect.arrayContaining(['Karim', 'Yanis', 'Peu importe']));
  });

  it('choisit un barber : ses prestations, le récap le nomme, le RDV est chez lui', async () => {
    const c = sami();
    await c.texte('Salut');
    await c.choix('Yanis');
    expect(c.body()).toContain('Avec Yanis.');
    await c.choix('Coupe');
    await c.choix('Mardi 15 déc.');
    await c.choix('11h');
    expect(c.body()).toContain('avec Yanis');
    expect(await mine()).toHaveLength(0);
    await c.choix('Oui');
    expect(await mine()).toEqual([expect.objectContaining({ barberId: yanis, referredFromBarberId: null, source: 'bot' })]);
  });

  it('un loueur du salon n’est pas dans la liste : il a son propre numéro', async () => {
    await h.db.insert(barbers).values({ salonId: h.karim.salon.id, firstName: 'Momo', status: 'loueur' });
    const c = sami();
    await c.texte('Salut');
    expect(c.titles()).not.toContain('Momo');
  });

  it('un seul barber : pas de question', async () => {
    await h.db.update(barbers).set({ active: false }).where(eq(barbers.id, yanis));
    const c = sami();
    await c.texte('Salut');
    expect(c.titles()).toContain('Coupe');
    expect(c.body()).not.toContain('Avec qui ?');
  });
});

describe('client habitué', () => {
  it('« Avec Yanis comme d’habitude ? » : [Oui] mène à ses prestations', async () => {
    await bookWith('Yanis');
    const c = sami();
    await c.texte('Salut');
    expect(c.body()).toContain("Avec Yanis comme d'habitude ?");
    expect(c.titles()).toEqual(['Oui', 'Autre barber', 'Mon RDV']);
    await c.choix('Oui');
    expect(c.body()).toContain('Avec Yanis.');
    expect(c.titles()).toContain('Coupe');
  });

  it('[Autre barber] : la liste ; le dernier barber choisi devient l’habituel', async () => {
    await bookWith('Yanis');
    await bookWith('Karim', '14h');
    const c = sami();
    await c.texte('Salut');
    expect(c.body()).toContain("Avec Karim comme d'habitude ?");
    await c.choix('Autre barber');
    expect(c.titles()).toEqual(expect.arrayContaining(['Karim', 'Yanis', 'Peu importe']));
  });

  it('« Mon RDV » : on le déplace, chez le même barber', async () => {
    await bookWith('Yanis');
    const c = sami();
    await c.texte('Salut');
    await c.choix('Mon RDV');
    await c.choix('Modifier mon RDV');
    await c.choix('Mercredi 16 déc.');
    await c.choix('10h');
    await c.choix('Oui');
    expect(await mine()).toEqual([expect.objectContaining({ barberId: yanis, startsAt: at(10, 0, '2026-12-16') })]);
  });
});

describe('« Peu importe »', () => {
  async function anyone() {
    const c = sami();
    await c.texte('Salut');
    await c.choix('Peu importe');
    await c.choix('Coupe');
    return c;
  }

  it('le premier créneau libre, tous barbers réunis : le récap dit avec qui', async () => {
    await busy(karim, at(10), at(12));
    const c = await anyone();
    await c.choix('Mardi 15 déc.');
    expect(c.titles()[0]).toBe('10h');
    expect(JSON.stringify(c.last())).toContain('avec Yanis');
    await c.choix('10h');
    expect(c.body()).toContain('avec Yanis');
    await c.choix('Oui');
    expect(await mine()).toEqual([expect.objectContaining({ barberId: yanis, referredFromBarberId: null })]);
  });

  it('créneau pris entre-temps chez l’un : repris chez l’autre seulement s’il est libre au clic', async () => {
    const c = await anyone();
    await c.choix('Mardi 15 déc.');
    await c.choix('11h');
    await busy(karim, at(11), at(11, 30));
    await busy(yanis, at(11), at(11, 30));
    await c.choix('Oui');
    expect(await mine()).toHaveLength(0);
    expect(c.body()).toContain("vient d'être pris");
  });

  it('les deux complets : liste d’attente sans barber précis', async () => {
    for (const id of [karim, yanis]) {
      await busy(id, at(10), at(13));
      await busy(id, at(14), at(19));
    }
    const c = await anyone();
    await c.choix('Me prévenir 🔔');
    await c.choix('Mardi 15 déc.');
    await c.choix('Après-midi');
    const [entry] = await h.db.select().from(waitlistEntries);
    expect(entry?.barberId).toBeNull();
  });
});

describe('d’un parcours à l’autre', () => {
  it('après « Peu importe », choisir Yanis ne propose que Yanis', async () => {
    const c = sami();
    await c.texte('Salut');
    await c.choix('Peu importe');
    await c.choix('Coupe');
    await c.choix('Mardi 15 déc.');
    await c.choix('11h');
    await c.choix('Oui');
    await c.texte('Salut');
    await c.choix('Autre barber');
    await c.choix('Yanis');
    await c.choix('Coupe');
    await c.choix('Mardi 15 déc.');
    expect(JSON.stringify(c.last())).not.toContain('avec Karim');
    await c.choix('14h');
    await c.choix('Oui');
    expect((await mine()).find((a) => a.startsAt.getTime() === at(14).getTime())?.barberId).toBe(yanis);
  });
});

describe('barber absent', () => {
  it('toute la journée (imprévu ou congé) : il reste dans la liste, avec « absent aujourd’hui »', async () => {
    await h.db.insert(timeBlocks).values({ barberId: yanis, kind: 'imprevu', startsAt: at(0, 0, '2026-12-14'), endsAt: at(23, 0, '2026-12-14') });
    h.setNow(at(9, 0, '2026-12-15'));
    await h.db.insert(timeBlocks).values({ barberId: yanis, kind: 'jour_off', startsAt: at(0), endsAt: at(23) });
    const c = sami();
    await c.texte('Salut');
    const list = c.last().interactive as { action: { sections: { rows: { title: string; description?: string }[] }[] } };
    const rows = list.action.sections.flatMap((s) => s.rows);
    expect(rows.find((r) => r.title === 'Yanis')?.description).toBe("absent aujourd'hui");
    expect(rows.find((r) => r.title === 'Karim')?.description).toBeUndefined();
  });

  it('habitué d’un absent : on le dit dans la question', async () => {
    await bookWith('Yanis');
    await h.db.insert(timeBlocks).values({ barberId: yanis, kind: 'jour_off', startsAt: at(0, 0, '2026-12-14'), endsAt: at(23, 0, '2026-12-14') });
    const c = sami();
    await c.texte('Salut');
    // Le 14 est un lundi (il ne travaille pas) : on passe au mardi.
    h.setNow(at(9, 0, '2026-12-15'));
    await h.db.insert(timeBlocks).values({ barberId: yanis, kind: 'jour_off', startsAt: at(0), endsAt: at(23) });
    await c.texte('Salut');
    expect(c.body()).toContain("Yanis est absent aujourd'hui");
  });

  it('une partie de la journée seulement : pas de mention', async () => {
    h.setNow(at(9));
    await h.db.insert(timeBlocks).values({ barberId: yanis, kind: 'imprevu', startsAt: at(14), endsAt: at(19) });
    const c = sami();
    await c.texte('Salut');
    expect(JSON.stringify(c.last())).not.toContain('absent');
  });

  it('prestation : la même chez les deux, affichée une fois, au prix le plus bas', async () => {
    await h.db.update(services).set({ priceCents: 1800 }).where(eq(services.barberId, yanis));
    const c = sami();
    await c.texte('Salut');
    await c.choix('Peu importe');
    expect(c.titles().filter((t) => t === 'Coupe')).toHaveLength(1);
    expect(JSON.stringify(c.last())).toContain('dès 18 €');
  });
});
