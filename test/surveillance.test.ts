/** /surveillance : « ok » ou « erreur », et rien d'autre. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clients, jobs, outboundMessages } from '../src/db/schema.js';
import { createMetaCheck, findAlerts, scrub } from '../src/monitoring/surveillance.js';
import { META_REFUSAL } from '../src/whatsapp/sender.js';
import { createHarness, type Harness } from './harness.js';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await h.close();
});

const ago = (minutes: number) => new Date(h.now.getTime() - minutes * 60_000);
const page = async () => {
  const r = await h.app.inject({ method: 'GET', url: '/surveillance' });
  return `${r.statusCode} ${r.body}`;
};
const kinds = async () => (await findAlerts({ db: h.db, now: h.now })).map((a) => a.kind);

let seq = 0;
async function refused(code: string, minutes = 5, clientId?: string) {
  const id =
    clientId ??
    (await h.db.insert(clients).values({ whatsappNumberId: h.karim.number.id, waId: `3360000${++seq}` }).returning())[0]!.id;
  await h.db.insert(outboundMessages).values({
    whatsappNumberId: h.karim.number.id,
    clientId: id,
    category: 'service',
    type: 'text',
    messageKey: 'test',
    status: 'failed',
    errorCode: code,
    statusUpdatedAt: ago(minutes),
  });
  return id;
}

describe('/surveillance', () => {
  it('rien à signaler : ok', async () => {
    expect(await page()).toBe('200 ok');
  });

  it('refus propre à un destinataire : erreur à partir de 3 différents en 1 h', async () => {
    const first = await refused('131026');
    await refused('131026', 5, first);
    await refused('131026', 5, first);
    await refused('131026');
    await refused('131026', 70); // trop ancien
    expect(await page()).toBe('200 ok');
    await refused('132001');
    expect(await page()).toBe('503 erreur');
    expect(await kinds()).toEqual(['refus']);
  });

  it.each([
    ['190', 'token'],
    ['131005', 'token'],
    ['131042', 'compte_meta'],
    ['368', 'compte_meta'],
  ])('code %s : erreur dès le premier (%s)', async (code, kind) => {
    await refused(code);
    expect(await kinds()).toEqual([kind]);
  });

  it('tâche abandonnée : erreur pendant 1 h, puis de nouveau ok', async () => {
    await h.db.insert(jobs).values({ type: 'rappel_veille', runAt: ago(30), status: 'echec', finishedAt: ago(30), lastError: 'bug' });
    expect(await page()).toBe('503 erreur');
    h.setNow(new Date(h.now.getTime() + 31 * 60_000).toISOString());
    expect(await page()).toBe('200 ok');
  });

  it('tâche abandonnée à cause d’un refus de Meta : comptée par le refus, pas par la tâche', async () => {
    await h.db
      .insert(jobs)
      .values({ type: 'imprevu', runAt: ago(5), status: 'echec', finishedAt: ago(5), lastError: `Message refusé : ${META_REFUSAL}131026] x` });
    expect(await page()).toBe('200 ok');
  });

  it('file bloquée : tâche due ou prise depuis plus de 10 min', async () => {
    await h.db.insert(jobs).values({ type: 'x', runAt: ago(5) });
    expect(await kinds()).toEqual([]);
    await h.db.insert(jobs).values({ type: 'x', runAt: ago(20), status: 'en_cours', lockedAt: ago(11) });
    expect(await kinds()).toEqual(['file']);
    await h.db.insert(jobs).values({ type: 'x', runAt: ago(11) });
    expect((await findAlerts({ db: h.db, now: h.now }))[0]!.detail).toContain('2 tâche(s)');
  });

  it('base inaccessible', async () => {
    const broken = { select: () => Promise.reject(new Error('connexion refusée')) };
    const alerts = await findAlerts({ db: { select: () => ({ from: () => ({ where: broken.select }) }) } as never, now: h.now });
    expect(alerts).toMatchObject([{ kind: 'base' }]);
  });

  it('token : vérifié sans envoyer de message, au plus toutes les 5 min ; Meta injoignable ignoré', async () => {
    let calls = 0;
    let answer: () => Response = () => new Response(JSON.stringify({ error: { code: 190 } }), { status: 401 });
    const check = createMetaCheck({
      db: h.db,
      version: 'v1',
      accessToken: 't',
      clock: () => h.now,
      fetchFn: (async () => {
        calls++;
        return answer();
      }) as typeof fetch,
    });
    expect(await findAlerts({ db: h.db, now: h.now, checkMeta: check })).toMatchObject([{ kind: 'token' }]);
    expect(await check()).toBe('190');
    expect(calls).toBe(1);
    h.setNow(new Date(h.now.getTime() + 6 * 60_000).toISOString());
    answer = () => {
      throw new Error('réseau');
    };
    expect(await check()).toBeNull();
    expect(calls).toBe(2);
    expect(h.meta.sent).toHaveLength(0);
  });

  it('les détails ne gardent ni numéros ni paramètres de requête', () => {
    expect(scrub('Failed query: select 1\nparams: Momo,33612345678')).toBe('Failed query: select 1 params: …');
    expect(scrub('numéro +33 6 12 34 56 78 refusé')).toBe('numéro … refusé');
  });
});
