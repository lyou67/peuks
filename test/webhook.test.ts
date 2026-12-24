/**
 * Tests de bout en bout du webhook : vraie app Fastify + vrai Postgres en mémoire (PGlite)
 * + faux Meta (aucun appel Internet).
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.js';
import { installDemoAgenda } from '../src/db/demo-agenda.js';
import type { Db } from '../src/db/client.js';
import { barbers, barberWindows, clients, inboundEvents, jobs, outboundMessages, salons, whatsappNumbers } from '../src/db/schema.js';
import { serializeEvent, webhookJobKey } from '../src/jobs/webhook-job.js';
import { parseWebhook } from '../src/whatsapp/parse.js';
import { createSender } from '../src/whatsapp/sender.js';
import { signBody } from '../src/whatsapp/signature.js';
import { buttonWebhook, createTestDb, fakeGraphApi, seedBarber, statusWebhook, textWebhook } from './helpers.js';

const SECRET = 'app-secret-test';
const VERIFY = 'verify-token-test';

let db: Db;
let app: App;
let meta: ReturnType<typeof fakeGraphApi>;

beforeEach(async () => {
  ({ db } = await createTestDb());
  const { barber, salon } = await seedBarber(db, { phoneNumberId: '111111111', firstName: 'Karim' });
  await installDemoAgenda(db, { barberId: barber.id, salonId: salon.id, today: '2026-12-14' });
  meta = fakeGraphApi();
  app = buildApp({ db, sender: createSender(db, meta.api), metaAppSecret: SECRET, whatsappVerifyToken: VERIFY, logLevel: 'silent' });
});

afterEach(async () => {
  await app.close();
});

/** Envoie un webhook signé comme le ferait Meta, puis attend la fin du traitement. */
async function post(payload: unknown, signature?: string) {
  const body = JSON.stringify(payload);
  const res = await app.inject({
    method: 'POST',
    url: '/webhook',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature ?? signBody(body, SECRET) },
    payload: body,
  });
  await app.drainBackground();
  return res;
}

describe('GET /health', () => {
  it('répond ok', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });
});

describe('GET /webhook (vérification par Meta)', () => {
  it('renvoie le challenge si le verify token est bon', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=1158201444`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('1158201444');
  });

  it('accepte aussi l’adresse avec un « / » final', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/webhook/?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=42`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('42');
  });

  it('répond 404 sur une adresse inconnue', async () => {
    const res = await app.inject({ method: 'GET', url: '/webhok' });
    expect(res.statusCode).toBe(404);
  });

  it('refuse un mauvais verify token', async () => {
    const res = await app.inject({ method: 'GET', url: '/webhook?hub.mode=subscribe&hub.verify_token=faux&hub.challenge=1' });
    expect(res.statusCode).toBe(403);
  });
});

describe('POST /webhook', () => {
  it('rejette une signature invalide et ne traite rien', async () => {
    const res = await post(textWebhook(), signBody('autre chose', SECRET));
    expect(res.statusCode).toBe(401);
    expect(meta.sent).toHaveLength(0);
    expect(await db.select().from(inboundEvents)).toHaveLength(0);
  });

  it('rejette une requête sans signature', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/webhook',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(textWebhook()),
    });
    expect(res.statusCode).toBe(401);
  });

  it('message texte d’un nouveau client → 200, client créé, liste des prestations avec la phrase RGPD', async () => {
    const res = await post(textWebhook({ name: 'Sami' }));
    expect(res.statusCode).toBe(200);

    expect(meta.sent).toHaveLength(1);
    const { phoneNumberId, payload } = meta.sent[0]!;
    expect(phoneNumberId).toBe('111111111');
    expect(payload.to).toBe('33600000001');
    const interactive = payload.interactive as { type: string; body: { text: string }; action: { sections: { rows: { title: string }[] }[] } };
    expect(interactive.type).toBe('list');
    expect(interactive.body.text).toContain('Karim');
    expect(interactive.body.text).toContain('effacer');
    expect(interactive.action.sections[0]!.rows.map((r) => r.title)).toEqual(['Coupe', 'Coupe + barbe', 'Barbe']);

    const [client] = await db.select().from(clients);
    expect(client?.firstName).toBe('Sami');
    expect(client?.rgpdNoticeSentAt).not.toBeNull();

    const [out] = await db.select().from(outboundMessages);
    expect(out).toMatchObject({ category: 'service', type: 'list', status: 'sent', wamid: 'wamid.SORTANT1', clientId: client!.id });

    const [inbound] = await db.select().from(inboundEvents);
    expect(inbound).toMatchObject({ kind: 'message', detail: 'text', clientId: client!.id });
    expect(inbound?.processedAt).not.toBeNull();
  });

  it('la phrase RGPD n’est envoyée qu’au premier message', async () => {
    await post(textWebhook({ wamid: 'wamid.1' }));
    await post(textWebhook({ wamid: 'wamid.2' }));
    const textes = meta.sent.map((s) => (s.payload.interactive as { body: { text: string } }).body.text);
    expect(textes[0]).toContain('effacer');
    expect(textes[1]).not.toContain('effacer');
  });

  it('IDEMPOTENCE : le même webhook reçu deux fois n’est traité qu’une fois', async () => {
    const payload = textWebhook({ wamid: 'wamid.DOUBLON' });
    const r1 = await post(payload);
    const r2 = await post(payload);
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200); // on répond quand même 200, sinon Meta réessaie
    expect(meta.sent).toHaveLength(1);
    expect(await db.select().from(inboundEvents)).toHaveLength(1);
  });

  it('IDEMPOTENCE : deux livraisons simultanées du même webhook → une seule réponse', async () => {
    const body = JSON.stringify(textWebhook({ wamid: 'wamid.SIMULTANE' }));
    const headers = { 'content-type': 'application/json', 'x-hub-signature-256': signBody(body, SECRET) };
    await Promise.all([
      app.inject({ method: 'POST', url: '/webhook', headers, payload: body }),
      app.inject({ method: 'POST', url: '/webhook', headers, payload: body }),
    ]);
    await app.drainBackground();
    expect(meta.sent).toHaveLength(1);
  });

  it('clic sur [Réserver] (menu à boutons) → liste des prestations', async () => {
    await post(buttonWebhook({ id: 'menu_reserver', title: 'Réserver' }));
    expect(meta.sent).toHaveLength(1);
    expect(meta.sent[0]!.payload).toMatchObject({
      type: 'interactive',
      interactive: { type: 'list', body: { text: 'Choisis ta prestation 👇' } },
    });
  });

  it('numéro de salon sans aucun barber : rien envoyé, pas de plantage', async () => {
    const [salon] = await db.insert(salons).values({ name: 'Salon unique' }).returning();
    await db.insert(whatsappNumbers).values({ phoneNumberId: '222', displayPhoneNumber: '+33 2', salonId: salon!.id, kind: 'test' });
    const res = await post(textWebhook({ phoneNumberId: '222' }));
    expect(res.statusCode).toBe(200);
    expect(meta.sent).toHaveLength(0);
    const [inbound] = await db.select().from(inboundEvents);
    expect(inbound?.error).toBeNull();
  });

  it('statuts : enregistrés, aucune réponse, jamais de retour en arrière (read puis delivered)', async () => {
    await post(textWebhook());
    expect(meta.sent).toHaveLength(1);
    const wamid = 'wamid.SORTANT1';

    await post(statusWebhook({ wamid, status: 'read' }));
    await post(statusWebhook({ wamid, status: 'delivered', billable: false })); // arrive en retard
    expect(meta.sent).toHaveLength(1); // aucune réponse aux statuts

    const [out] = await db.select().from(outboundMessages).where(eq(outboundMessages.wamid, wamid));
    expect(out?.status).toBe('read');
    const statuts = await db.select().from(inboundEvents).where(eq(inboundEvents.kind, 'status'));
    expect(statuts.map((s) => s.detail).sort()).toEqual(['delivered', 'read']);
  });

  it('statut « failed » enregistré avec le code d’erreur', async () => {
    await post(textWebhook());
    const payload = statusWebhook({ wamid: 'wamid.SORTANT1', status: 'failed' });
    (payload.entry[0]!.changes[0]!.value.statuses[0] as Record<string, unknown>).errors = [{ code: 131047, title: 'Re-engagement message' }];
    await post(payload);
    const [out] = await db.select().from(outboundMessages);
    expect(out).toMatchObject({ status: 'failed', errorCode: '131047' });
  });

  it('type de message inconnu (sticker) → 200, enregistré, pas de réponse, pas de plantage', async () => {
    const payload = textWebhook();
    const msg = payload.entry[0]!.changes[0]!.value.messages[0]! as Record<string, unknown>;
    delete msg.text;
    msg.type = 'sticker';
    const res = await post(payload);
    expect(res.statusCode).toBe(200);
    expect(meta.sent).toHaveLength(0);
    const [inbound] = await db.select().from(inboundEvents);
    expect(inbound).toMatchObject({ detail: 'sticker', error: null });
  });

  it('message sur un numéro inconnu → 200, rien envoyé', async () => {
    const res = await post(textWebhook({ phoneNumberId: '999' }));
    expect(res.statusCode).toBe(200);
    expect(meta.sent).toHaveLength(0);
  });

  it('contact exclu par le barber → aucune réponse', async () => {
    await post(textWebhook({ wamid: 'wamid.1' }));
    await db.update(clients).set({ excluded: true });
    await post(textWebhook({ wamid: 'wamid.2' }));
    expect(meta.sent).toHaveLength(1);
  });

  it('JSON invalide mais bien signé → 400', async () => {
    const raw = '{pas du json';
    const bad = await app.inject({
      method: 'POST',
      url: '/webhook',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(raw, SECRET) },
      payload: raw,
    });
    expect(bad.statusCode).toBe(400);
  });

  it('un envoi qui échoue chez Meta est enregistré en « failed »', async () => {
    meta.failNextSend();
    const res = await post(textWebhook());
    expect(res.statusCode).toBe(200);
    const [out] = await db.select().from(outboundMessages);
    expect(out).toMatchObject({ status: 'failed', errorCode: '131030', wamid: null });
    // La phrase RGPD n'a pas été reçue : elle sera renvoyée au prochain message.
    const [client] = await db.select().from(clients);
    expect(client?.rgpdNoticeSentAt).toBeNull();
  });
});

describe('file de tâches (étape 4A)', () => {
  it('le webhook est ENREGISTRÉ avant la réponse 200 : un redémarrage ne le perd pas', async () => {
    const body = JSON.stringify(textWebhook({ wamid: 'wamid.PERSISTE' }));
    const res = await app.inject({
      method: 'POST',
      url: '/webhook',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(body, SECRET) },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    // Pas encore traité (le worker ne tourne pas) : la tâche attend en base.
    const [job] = await db.select().from(jobs);
    expect(job).toMatchObject({ type: 'webhook_event', status: 'a_faire', dedupeKey: webhookJobKey('wamid.PERSISTE') });
    expect(meta.sent).toHaveLength(0);

    // « Redémarrage » : une NOUVELLE app sur la même base reprend la tâche.
    await app.close();
    app = buildApp({ db, sender: createSender(db, meta.api), metaAppSecret: SECRET, whatsappVerifyToken: VERIFY, logLevel: 'silent' });
    await app.drainBackground();
    expect(meta.sent).toHaveLength(1);
    const [done] = await db.select().from(jobs);
    // Le texte du client est effacé de la tâche une fois traitée (RGPD).
    expect(done).toMatchObject({ status: 'fait', payload: {} });
  });

  it('un webhook renvoyé par Meta ne crée pas une 2e tâche', async () => {
    await post(textWebhook({ wamid: 'wamid.DOUBLE' }));
    await post(textWebhook({ wamid: 'wamid.DOUBLE' }));
    expect(await db.select().from(jobs)).toHaveLength(1);
    expect(meta.sent).toHaveLength(1);
  });

  it('un traitement raté est rejoué sans renvoyer la réponse déjà partie', async () => {
    // 1er essai : le message part, puis le traitement plante (simulé en marquant l'événement non fini).
    await post(textWebhook({ wamid: 'wamid.REJOUE' }));
    expect(meta.sent).toHaveLength(1);
    await db.update(inboundEvents).set({ processedAt: null }).where(eq(inboundEvents.wamid, 'wamid.REJOUE'));
    // La tâche est remise « à faire » avec son contenu (vidé après le 1er passage).
    const event = serializeEvent(parseWebhook(textWebhook({ wamid: 'wamid.REJOUE' }))[0]!);
    await db.update(jobs).set({ status: 'a_faire', payload: { event } }).where(eq(jobs.dedupeKey, webhookJobKey('wamid.REJOUE')));
    await app.drainBackground();
    // Même clé d'envoi « reply:wamid.REJOUE:0 » : rien de plus n'est parti.
    expect(meta.sent).toHaveLength(1);
    const [ev] = await db.select().from(inboundEvents).where(eq(inboundEvents.wamid, 'wamid.REJOUE'));
    expect(ev!.processedAt).not.toBeNull();
  });

  it('le numéro perso d’un barber n’est jamais créé comme client (pas de menu)', async () => {
    await db.update(barbers).set({ personalPhone: '33611111111' });
    await post(textWebhook({ from: '33611111111', wamid: 'wamid.BARBER' }));
    expect(meta.sent).toHaveLength(0);
    expect(await db.select().from(clients)).toHaveLength(0);
    const [w] = await db.select().from(barberWindows);
    expect(w).toBeDefined();
  });

  it('la fenêtre de 24 h ne recule jamais (vieux webhook rejoué)', async () => {
    await post(textWebhook({ wamid: 'wamid.RECENT', timestamp: '1797000000' }));
    await post(textWebhook({ wamid: 'wamid.VIEUX', timestamp: '1765370000' }));
    const [c] = await db.select().from(clients);
    expect(c!.lastMessageAt?.getTime()).toBe(1797000000 * 1000);
  });
});
