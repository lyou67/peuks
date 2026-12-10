import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.js';
import { readConfig } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import { clients, outboundMessages } from '../src/db/schema.js';
import { createDryRunGraphApi, maskPhone } from '../src/whatsapp/dry-run.js';
import { createSender } from '../src/whatsapp/sender.js';
import { signBody } from '../src/whatsapp/signature.js';
import { buttonWebhook, createTestDb, seedBarber, textWebhook } from './helpers.js';

const SECRET = 'secret';

describe('mode simulation (WHATSAPP_DRY_RUN=true)', () => {
  let db: Db;
  let app: App;
  let printed: string[];

  beforeEach(async () => {
    ({ db } = await createTestDb());
    await seedBarber(db, { firstName: 'Karim' });
    printed = [];
    const sender = createSender(db, createDryRunGraphApi((t) => printed.push(t)));
    app = buildApp({ db, sender, metaAppSecret: SECRET, whatsappVerifyToken: 'v', logLevel: 'silent' });
  });
  afterEach(() => app.close());

  async function post(payload: unknown) {
    const body = JSON.stringify(payload);
    const res = await app.inject({
      method: 'POST',
      url: '/webhook',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(body, SECRET) },
      payload: body,
    });
    await app.drainBackground();
    return res;
  }

  it('affiche le message (destinataire masqué, texte, boutons) et l’enregistre en « simule »', async () => {
    expect((await post(textWebhook({ from: '33612345678' }))).statusCode).toBe(200);

    expect(printed).toHaveLength(1);
    const out = printed[0]!;
    expect(out).toContain('SIMULATION');
    expect(out).toContain('3361…78');
    expect(out).not.toContain('33612345678');
    expect(out).toContain('boutons');
    expect(out).toContain('Karim');
    expect(out).toContain('[Réserver] [Modifier] [Annuler]');

    const [row] = await db.select().from(outboundMessages);
    expect(row).toMatchObject({ status: 'simule', wamid: null, category: 'service', type: 'buttons' });
  });

  it('la phrase RGPD n’est pas marquée « envoyée » en simulation', async () => {
    await post(textWebhook());
    const [client] = await db.select().from(clients);
    expect(client?.rgpdNoticeSentAt).toBeNull();
  });

  it('un clic de bouton affiche la réponse texte', async () => {
    await post(buttonWebhook({ id: 'menu_annuler', title: 'Annuler' }));
    expect(printed[0]).toContain('Bien reçu : Annuler — cette fonction arrive bientôt');
  });

  it('masque les numéros', () => {
    expect(maskPhone('33612345678')).toBe('3361…78');
    expect(maskPhone('123')).toBe('…');
  });
});

describe('lecture de WHATSAPP_DRY_RUN', () => {
  const base = {
    DATABASE_URL: 'postgres://x',
    GRAPH_API_VERSION: 'v27.0',
    META_APP_SECRET: 's',
    WHATSAPP_VERIFY_TOKEN: 'v',
  };

  it('true : le token d’accès n’est pas obligatoire', () => {
    expect(readConfig({ ...base, WHATSAPP_DRY_RUN: 'true' }).whatsappDryRun).toBe(true);
  });

  it('false ou absent : envoi réel, token obligatoire', () => {
    expect(() => readConfig({ ...base, WHATSAPP_DRY_RUN: 'false' })).toThrow(/WHATSAPP_ACCESS_TOKEN/);
    expect(readConfig({ ...base, WHATSAPP_ACCESS_TOKEN: 't' }).whatsappDryRun).toBe(false);
  });

  it('refuse une valeur ambiguë', () => {
    expect(() => readConfig({ ...base, WHATSAPP_DRY_RUN: 'oui' })).toThrow(/true ou false/);
  });
});
