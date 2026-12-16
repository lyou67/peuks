/**
 * « T'es à l'heure ? [Oui] [+10] [+20] » (étape 4C) : quand la question part au barber (fréquence,
 * jours, horaires, RDV dans l'heure, coupure) et ce que font ses boutons.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkDelayCheckSettings, parsePersonalPhone } from '../src/agenda/settings.js';
import { loadDayDelay, pressDelay } from '../src/agenda/delays.js';
import { parisDateTime } from '../src/agenda/time.js';
import { CHECKIN_JOB, checkinButtonIds, planCheckinTick, runCheckins } from '../src/delays/checkin.js';
import { appointments, barberDelayEvents, barbers, clients, jobs, timeBlocks } from '../src/db/schema.js';
import { DEFAULT_POLICY } from '../src/reminders/rules.js';
import { createSender } from '../src/whatsapp/sender.js';
import { createHarness, type Harness } from './harness.js';

/** Vendredi 18 décembre 2026. Karim travaille de 10h à 13h et de 14h à 19h. */
const VEN = '2026-12-18';
const at = (h: number, m = 0, day = VEN) => parisDateTime(day, h * 60 + m);
const PERSO = '33611223344';

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
  await h.db.update(barbers).set({ personalPhone: PERSO }).where(eq(barbers.id, h.karim.barber.id));
});
afterEach(async () => {
  await h.close();
});

let n = 0;
async function rdv(start: Date) {
  const [client] = await h.db.insert(clients).values({ whatsappNumberId: h.karim.number.id, waId: `3370000${++n}` }).returning();
  const [a] = await h.db
    .insert(appointments)
    .values({ barberId: h.karim.barber.id, clientId: client!.id, startsAt: start, endsAt: new Date(start.getTime() + 30 * 60_000), status: 'confirme' })
    .returning();
  return a!;
}

/** Fait tourner la vérification à cette heure. Renvoie le nombre de messages partis. */
async function tick(when: Date): Promise<number> {
  h.setNow(when);
  return runCheckins({
    db: h.db,
    sender: createSender(h.db, h.meta.api, { clock: () => when }),
    clock: () => when,
    policy: DEFAULT_POLICY,
    log: { info() {}, warn() {}, error() {} },
  });
}
const toBarber = () => h.meta.sent.filter((s) => s.payload.to === PERSO);
const patch = (values: Partial<typeof barbers.$inferInsert>) => h.db.update(barbers).set(values).where(eq(barbers.id, h.karim.barber.id));

describe('à qui et quand', () => {
  it('vendredi, en service, RDV dans 30 min : le modèle part avec ses 3 boutons', async () => {
    await rdv(at(15, 30));
    expect(await tick(at(15))).toBe(1);
    expect(toBarber()).toHaveLength(1);
    const payload = JSON.stringify(toBarber()[0]!.payload);
    expect(payload).toContain('"type":"template"');
    for (const id of checkinButtonIds(h.karim.barber.id, at(15))) expect(payload).toContain(id);
  });

  it('samedi aussi, mardi non (vendredi et samedi par défaut)', async () => {
    await rdv(at(15, 30, '2026-12-15'));
    expect(await tick(at(15, 0, '2026-12-15'))).toBe(0);
    await rdv(at(15, 30, '2026-12-19'));
    expect(await tick(at(15, 0, '2026-12-19'))).toBe(1);
  });

  it('jours réglés par le barber', async () => {
    await patch({ delayCheckDays: [2] });
    await rdv(at(15, 30, '2026-12-15'));
    await rdv(at(15, 30));
    expect(await tick(at(15, 0, '2026-12-15'))).toBe(1);
    expect(await tick(at(15))).toBe(0);
  });

  it('coupée par le barber', async () => {
    await patch({ delayCheckEnabled: false });
    await rdv(at(15, 30));
    expect(await tick(at(15))).toBe(0);
  });

  it('pas de numéro perso, ou barber désactivé', async () => {
    await rdv(at(15, 30));
    await patch({ personalPhone: null });
    expect(await tick(at(15))).toBe(0);
    await patch({ personalPhone: PERSO, active: false });
    expect(await tick(at(15))).toBe(0);
  });

  it('aucun RDV : rien', async () => {
    expect(await tick(at(15))).toBe(0);
  });

  it('aucun RDV qui commence dans l’heure qui vient : rien (ni 61 min plus tard, ni déjà commencé)', async () => {
    await rdv(at(16, 1));
    await rdv(at(14, 45));
    expect(await tick(at(15))).toBe(0);
    expect(await tick(at(15, 1))).toBe(1);
  });

  it('un RDV annulé ne compte pas', async () => {
    const a = await rdv(at(15, 30));
    await h.db.update(appointments).set({ status: 'annule' }).where(eq(appointments.id, a.id));
    expect(await tick(at(15))).toBe(0);
  });

  it('en dehors des horaires, et pendant la pause : rien', async () => {
    await rdv(at(10));
    expect(await tick(at(9, 30))).toBe(0);
    await rdv(at(14));
    expect(await tick(at(13, 30))).toBe(0);
  });

  it('créneau bloqué ou imprévu en cours : rien', async () => {
    await rdv(at(15, 45));
    await h.db.insert(timeBlocks).values({ barberId: h.karim.barber.id, kind: 'bloque', startsAt: at(15), endsAt: at(15, 30) });
    expect(await tick(at(15, 10))).toBe(0);
    expect(await tick(at(15, 35))).toBe(1);
  });
});

describe('fréquence', () => {
  it('au plus une fois toutes les 2 h', async () => {
    await rdv(at(15, 30));
    await rdv(at(16, 30));
    await rdv(at(17, 30));
    expect(await tick(at(15))).toBe(1);
    expect(await tick(at(15, 10))).toBe(0);
    expect(await tick(at(16, 59))).toBe(0);
    expect(await tick(at(17))).toBe(1);
  });

  it('deux passages en même temps : un seul message', async () => {
    await rdv(at(15, 30));
    const counts = await Promise.all([tick(at(15)), tick(at(15))]);
    expect(counts[0]! + counts[1]!).toBe(1);
    expect(toBarber()).toHaveLength(1);
  });

  it('rien s’il a touché à un bouton de retard dans les 2 dernières heures', async () => {
    await rdv(at(15, 30));
    await rdv(at(17, 30));
    await pressDelay(h.db, { barberId: h.karim.barber.id, kind: 'plus_10', now: at(14, 50) });
    expect(await tick(at(15))).toBe(0);
    expect(await tick(at(16, 51))).toBe(1);
  });

  it('les retards d’un autre barber ne comptent pas', async () => {
    const [yanis] = await h.db.insert(barbers).values({ salonId: h.karim.salon.id, firstName: 'Yanis', status: 'salarie' }).returning();
    await pressDelay(h.db, { barberId: yanis!.id, kind: 'plus_10', now: at(14, 50) });
    await rdv(at(15, 30));
    expect(await tick(at(15))).toBe(1);
  });
});

describe('tâche périodique', () => {
  it('une seule tâche par créneau de 10 min, et elle se replanifie', async () => {
    await planCheckinTick(h.db, at(14, 52));
    await planCheckinTick(h.db, at(14, 58));
    expect(await h.jobsOf(CHECKIN_JOB)).toHaveLength(1);
    await rdv(at(15, 30));
    await h.at(at(15));
    expect(toBarber()).toHaveLength(1);
    const planned = await h.db.select().from(jobs).where(and(eq(jobs.type, CHECKIN_JOB), eq(jobs.status, 'a_faire')));
    expect(planned).toHaveLength(1);
    expect(planned[0]!.runAt).toEqual(at(15, 10));
  });
});

describe('ses boutons', () => {
  const press = (answer: 0 | 1 | 2, from = PERSO) => h.client(from, 'Karim').pressId(checkinButtonIds(h.karim.barber.id, at(15))[answer]);
  const delay = async () => (await loadDayDelay(h.db, h.karim.barber.id, VEN, h.now)).currentMinutes;

  beforeEach(async () => {
    await rdv(at(15, 30));
    expect(await tick(at(15))).toBe(1);
    h.setNow(at(15, 3));
  });

  it('+10 : comme le bouton +10 de l’écran, et noté « venu de la vérification »', async () => {
    await press(1);
    expect(await delay()).toBe(10);
    const events = await h.db.select().from(barberDelayEvents);
    expect(events).toMatchObject([{ kind: 'plus_10', fromCheckin: true }]);
  });

  it('+20 : les clients sont prévenus après le délai de regroupement', async () => {
    await press(2);
    expect(await delay()).toBe(20);
    await h.at(at(15, 6));
    expect(await h.outboundOf('alerte_retard')).toHaveLength(1);
  });

  it('Oui : « À l’heure »', async () => {
    await press(0);
    expect(await delay()).toBe(0);
    expect(await h.db.select().from(barberDelayEvents)).toMatchObject([{ kind: 'a_l_heure', fromCheckin: true }]);
  });

  it('aucun message en réponse, et aucun menu de réservation', async () => {
    const before = h.meta.sent.length;
    await press(1);
    expect(h.meta.sent).toHaveLength(before);
    expect(await h.db.select().from(clients).where(eq(clients.waId, PERSO))).toHaveLength(0);
  });

  it('une seule réponse par question', async () => {
    await press(1);
    await press(2);
    expect(await delay()).toBe(10);
  });

  it('bouton d’une question plus ancienne : sans effet', async () => {
    await patch({ delayCheckSentAt: at(17) });
    await press(2);
    expect(await delay()).toBe(0);
  });

  it('bouton de la veille : sans effet', async () => {
    h.setNow(at(15, 0, '2026-12-19'));
    await press(2);
    expect(await h.db.select().from(barberDelayEvents)).toHaveLength(0);
  });

  it('le même bouton envoyé par un client : sans effet', async () => {
    await press(2, '33799999999');
    expect(await h.db.select().from(barberDelayEvents)).toHaveLength(0);
  });

  it('le bouton d’un collègue envoyé par Karim : sans effet', async () => {
    const [yanis] = await h.db.insert(barbers).values({ salonId: h.karim.salon.id, firstName: 'Yanis', status: 'salarie', delayCheckSentAt: at(15) }).returning();
    await h.client(PERSO, 'Karim').pressId(checkinButtonIds(yanis!.id, at(15))[2]);
    expect(await h.db.select().from(barberDelayEvents)).toHaveLength(0);
  });
});

describe('réglages du barber', () => {
  it.each([
    ['06 12 34 56 78', '33612345678'],
    ['+33 6 12 34 56 78', '33612345678'],
    ['0033612345678', '33612345678'],
    ['07.12.34.56.78', '33712345678'],
    ['+32 470 12 34 56', '32470123456'],
    ['', null],
  ])('%s → %s', (raw, expected) => {
    expect(parsePersonalPhone(raw)).toEqual({ ok: true, value: expected });
  });

  it.each(['abc', '12', '06 12 34'])('refuse « %s »', (raw) => {
    expect(parsePersonalPhone(raw).ok).toBe(false);
  });

  it('jours cochés et marche / arrêt', () => {
    expect(checkDelayCheckSettings({ perso: '0612345678', verif: 'on', verif5: 'on', verif6: 'on' })).toEqual({
      ok: true,
      value: { personalPhone: '33612345678', delayCheckEnabled: true, delayCheckDays: [5, 6] },
    });
    expect(checkDelayCheckSettings({ perso: '0612345678' })).toEqual({
      ok: true,
      value: { personalPhone: '33612345678', delayCheckEnabled: false, delayCheckDays: [] },
    });
    expect(checkDelayCheckSettings({ perso: '0612345678', verif: 'on' }).ok).toBe(false);
  });
});
