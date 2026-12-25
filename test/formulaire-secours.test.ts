/** Le formulaire WhatsApp : secours par les boutons, plafond, compteurs, sécurité, effacement. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { asc } from 'drizzle-orm';
import { parisDateTime } from '../src/agenda/time.js';
import { clients, flowSessions, outboundMessages, salons, services, whatsappNumbers } from '../src/db/schema.js';
import { justOverQuotaAlert, serviceMessages } from '../src/costs/quota.js';
import { createFormGuard, SLOW_IN_A_ROW, SLOW_MS, SLOW_PAUSE_MS } from '../src/flows/guard.js';
import { countForms, FORM_TTL_MS } from '../src/flows/session.js';
import { findAlerts } from '../src/monitoring/surveillance.js';
import { eraseClient } from '../src/privacy/erase.js';
import { purge } from '../src/privacy/jobs.js';
import { statusWebhook } from './helpers.js';
import { createHarness, eq, type Harness } from './harness.js';

const SAMI = '33600000001';
const NORA = '33600000002';
const MARDI = '2026-12-15';
const at = (time: string, date = MARDI) => {
  const [h, m] = time.split(':').map(Number);
  return parisDateTime(date, h! * 60 + m!);
};
const iso = (time: string, date = MARDI) => at(time, date).toISOString();
type Data = Record<string, any>;

let h: Harness;
let sami: ReturnType<Harness['client']>;
async function setup(opts: Parameters<typeof createHarness>[0] = {}) {
  await h?.close();
  h = await createHarness({ form: true, ...opts });
  sami = h.client(SAMI);
}
beforeEach(() => setup());
afterEach(() => h.close());

const karimServices = () => h.db.select().from(services).where(eq(services.barberId, h.karim.barber.id)).orderBy(asc(services.sortOrder));
const service = async (name = 'Coupe') => (await karimServices()).find((s) => s.name === name)!;
const sessions = () => h.db.select().from(flowSessions).orderBy(asc(flowSessions.createdAt));

/** Écrit « Salut », remplit tout, confirme. */
async function reserver(c = sami, heure = iso('14:00'), extra: object = {}) {
  await c.texte('Salut');
  const f = h.formulaire(c);
  await f.ouvrir();
  await f.etape('prestation', { prestation: (await service()).id, ...extra });
  await f.etape('heure', { heure1: [heure] });
  const fin = await f.etape('confirmer');
  return { f, fin };
}

describe('secours : les boutons', () => {
  it('le client écrit BOUTONS : boutons pendant 24 h, puis de nouveau le formulaire', async () => {
    await sami.texte('Salut');
    await sami.texte('boutons');
    expect(sami.titles()).toContain('Coupe');
    await sami.choix('Coupe');
    await sami.choix('Mardi 15 déc.');
    await sami.choix('14h');
    await sami.choix('Oui');
    expect(await h.appointmentsOf(SAMI)).toHaveLength(1);
    expect((await sessions())[0]).toMatchObject({ fallbackReason: 'demande' });
    await sami.texte('Salut');
    expect((sami.last() as Data).interactive.type).not.toBe('flow');
    h.setNow(new Date(h.now.getTime() + 25 * 3_600_000));
    await sami.texte('Salut');
    expect((sami.last() as Data).interactive.type).toBe('flow');
  });

  it('Meta refuse le formulaire : les boutons partent aussitôt, et tout le numéro y passe 30 min', async () => {
    h.meta.failNextSend('132069');
    await sami.texte('Salut');
    expect(sami.sent()).toHaveLength(1);
    expect(sami.titles()).toContain('Coupe');
    const nora = h.client(NORA, 'Nora');
    await nora.texte('Salut');
    expect(nora.titles()).toContain('Coupe');
    expect((await findAlerts({ db: h.db, now: h.now })).map((a) => a.kind)).toEqual(['formulaire']);
    h.setNow(new Date(h.now.getTime() + 31 * 60_000));
    const lea = h.client('33600000003', 'Léa');
    await lea.texte('Salut');
    expect((lea.last() as Data).interactive.type).toBe('flow');
  });

  it('refus propre à un seul téléphone : les autres gardent le formulaire', async () => {
    h.meta.failNextSend('131026');
    await sami.texte('Salut');
    expect(sami.titles()).toContain('Coupe');
    const nora = h.client(NORA, 'Nora');
    await nora.texte('Salut');
    expect((nora.last() as Data).interactive.type).toBe('flow');
    expect(await findAlerts({ db: h.db, now: h.now })).toEqual([]);
  });

  it('refus annoncé après coup par Meta : les boutons partent tout seuls, une seule fois', async () => {
    await sami.texte('Salut');
    const [out] = await h.db.select().from(outboundMessages);
    const refus = statusWebhook({ wamid: out!.wamid!, status: 'failed', to: SAMI } as never);
    await h.post(refus);
    await h.post(refus);
    expect(sami.sent()).toHaveLength(2);
    expect(sami.titles()).toContain('Coupe');
  });

  it('serveur trop lent plusieurs fois de suite : pause, puis retour', () => {
    let now = h.now;
    const guard = createFormGuard(() => now);
    const lent = { etape: 'jour', ms: SLOW_MS + 1, http: 200 };
    for (let i = 1; i < SLOW_IN_A_ROW; i++) guard.record(lent);
    guard.record({ etape: 'jour', ms: 20, http: 200 });
    for (let i = 1; i < SLOW_IN_A_ROW; i++) guard.record(lent);
    expect(guard.isSlow()).toBe(false);
    guard.record({ etape: 'jour', ms: 5, http: 500 });
    expect(guard.isSlow()).toBe(true);
    now = new Date(now.getTime() + SLOW_PAUSE_MS);
    expect(guard.isSlow()).toBe(false);
  });

  it('interrupteur du salon : coupé, plus aucun formulaire', async () => {
    await h.db.update(salons).set({ bookingFormEnabled: false });
    await sami.texte('Salut');
    expect(sami.titles()).toContain('Coupe');
    expect(await sessions()).toHaveLength(0);
  });
});

describe('plafond et compteurs', () => {
  it('au plafond, un message incompris renvoie vers le barber ; réserver et annuler marchent toujours', async () => {
    await setup({ maxForm: 3 });
    await sami.texte('Salut'); // 1
    const f = h.formulaire(sami);
    await sami.texte('tu fais les couleurs ?'); // 2 : le formulaire, renvoyé une fois
    await h.db.update(clients).set({ greeting: null });
    const { conversations } = await import('../src/db/schema.js');
    await h.db.update(conversations).set({ nudged: false });
    await sami.texte('allo ?'); // 3 = plafond
    expect(sami.body()).toBe('Je te laisse voir directement avec Karim 🙂');
    await f.ouvrir();
    await f.etape('prestation', { prestation: (await service()).id });
    await f.etape('heure', { heure1: [iso('14:00')] });
    await f.etape('confirmer');
    expect(sami.body()).toContain("C'est calé avec Karim ✅");
    await sami.texte('annuler');
    expect((sami.last() as Data).interactive.type).toBe('flow');
  });

  it('chiffres de « npm run couts » : envoyés, terminés, abandonnés, repassés aux boutons', async () => {
    await reserver();
    const nora = h.client(NORA, 'Nora');
    await nora.texte('Salut');
    const lea = h.client('33600000003', 'Léa');
    await lea.texte('Salut');
    await lea.texte('BOUTONS');
    h.meta.failNextSend('131026');
    await h.client('33600000004', 'Max').texte('Salut');
    const period = { from: new Date(h.now.getTime() - 3_600_000), to: new Date(h.now.getTime() + 3_600_000) };
    const plusTard = new Date(h.now.getTime() + FORM_TTL_MS + 1000);
    expect(await countForms(h.db, period, plusTard)).toEqual({
      sent: 3, opened: 1, finished: 1, abandoned: 1, fallback: { demande: 1, refus: 1, lenteur: 0 },
    });
  });

  it('compteur mensuel par numéro : alerte au passage de 800, une heure', async () => {
    const row = (createdAt: Date, status: 'sent' | 'failed' = 'sent') => ({
      whatsappNumberId: h.karim.number.id, category: 'service' as const, type: 'text' as const, messageKey: 't', status, createdAt,
    });
    const hier = new Date(h.now.getTime() - 24 * 3_600_000);
    await h.db.insert(outboundMessages).values([...Array.from({ length: 799 }, () => row(hier)), row(hier, 'failed'), row(new Date('2026-11-30T12:00:00Z'))]);
    expect((await serviceMessages(h.db, '2026-12'))[0]!.messages).toBe(799);
    expect(await justOverQuotaAlert(h.db, h.now, 3_600_000)).toEqual([]);
    await h.db.insert(outboundMessages).values(row(new Date(h.now.getTime() - 60_000)));
    const alerts = await findAlerts({ db: h.db, now: h.now });
    expect(alerts.map((a) => a.kind)).toEqual(['quota']);
    expect(alerts[0]!.detail).toContain('800');
    expect(await findAlerts({ db: h.db, now: new Date(h.now.getTime() + 2 * 3_600_000) })).toEqual([]);
  });
});

describe('sécurité et données', () => {
  it('jeton inconnu, expiré, ou d’un numéro coupé : refusé', async () => {
    expect((await h.callForm({ action: 'INIT', flow_token: 'inconnu' })).status).toBe(427);
    await sami.texte('Salut');
    const f = h.formulaire(sami);
    await h.db.update(whatsappNumbers).set({ active: false });
    expect((await f.call({ action: 'INIT' })).status).toBe(427);
    await h.db.update(whatsappNumbers).set({ active: true });
    h.setNow(new Date(h.now.getTime() + FORM_TTL_MS));
    expect((await f.call({ action: 'INIT' })).status).toBe(427);
  });

  it('le jeton n’est pas en clair dans la base', async () => {
    await sami.texte('Salut');
    const { token } = h.formulaire(sami);
    expect(JSON.stringify(await sessions())).not.toContain(token);
  });

  it('le RDV d’un autre client : ni vu, ni annulé, ni déplacé', async () => {
    await reserver(h.client(NORA, 'Nora'));
    const [deNora] = await h.appointmentsOf(NORA);
    await sami.texte('Salut');
    const f = h.formulaire(sami);
    const ouverture = await f.ouvrir();
    expect(JSON.stringify(ouverture)).not.toContain(deNora!.id);
    for (const choix of [`annuler:${deNora!.id}`, `deplacer:${deNora!.id}`]) {
      expect((await f.call({ action: 'data_exchange', data: { etape: 'accueil', choix } })).status).toBe(427);
    }
    expect((await f.call({ action: 'data_exchange', data: { etape: 'annuler' } })).status).toBe(427);
    expect((await h.appointmentsOf(NORA))[0]).toMatchObject({ status: 'confirme', startsAt: at('14:00') });
  });

  it('SUPPRIMER efface aussi ses formulaires ; la purge coupe le lien à 60 jours, la ligne à 12 mois', async () => {
    await reserver();
    await reserver(h.client(NORA, 'Nora'), iso('16:00'));
    await eraseClient(h.db, { waId: SAMI, now: h.now, apply: true });
    expect(await sessions()).toHaveLength(1);
    await purge(h.db, new Date(h.now.getTime() + 61 * 24 * 3_600_000));
    expect((await sessions())[0]).toMatchObject({ clientId: null, appointmentId: null, state: {}, result: 'rdv' });
    await purge(h.db, new Date(h.now.getTime() + 366 * 24 * 3_600_000));
    expect(await sessions()).toHaveLength(0);
  });
});
