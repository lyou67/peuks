import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.js';
import { readConfig } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import { installDemoAgenda } from '../src/db/demo-agenda.js';
import { clients, outboundMessages } from '../src/db/schema.js';
import { createDryRunGraphApi, describePayload, maskPhone } from '../src/whatsapp/dry-run.js';
import { buildPayload } from '../src/whatsapp/payloads.js';
import { createSender } from '../src/whatsapp/sender.js';
import { signBody } from '../src/whatsapp/signature.js';
import { readLastOptions, recordLastMessage } from '../src/whatsapp/simulation.js';
import { buttonWebhook, createTestDb, seedBarber, textWebhook } from './helpers.js';

const SECRET = 'secret';

describe('mode simulation (WHATSAPP_DRY_RUN=true)', () => {
  let db: Db;
  let app: App;
  let printed: string[];
  let dir: string;

  beforeEach(async () => {
    ({ db } = await createTestDb());
    const { barber, salon } = await seedBarber(db, { firstName: 'Karim' });
    await installDemoAgenda(db, { barberId: barber.id, salonId: salon.id, today: '2026-12-14' });
    printed = [];
    dir = mkdtempSync(join(tmpdir(), 'fade-simu-'));
    const sender = createSender(
      db,
      createDryRunGraphApi(
        (t) => printed.push(t),
        (to, payload) => recordLastMessage(to, payload, dir),
      ),
    );
    app = buildApp({ db, sender, metaAppSecret: SECRET, whatsappVerifyToken: 'v', logLevel: 'silent' });
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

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

  it('affiche le message (destinataire masqué, texte, options numérotées) et l’enregistre en « simule »', async () => {
    expect((await post(textWebhook({ from: '33612345678' }))).statusCode).toBe(200);

    expect(printed).toHaveLength(1);
    const out = printed[0]!;
    expect(out).toContain('SIMULATION');
    expect(out).toContain('3361…78');
    expect(out).not.toContain('33612345678');
    expect(out).toContain('liste interactive');
    expect(out).toContain('Karim');
    expect(out).toContain('1. Coupe — 30 min · 20 €');
    expect(out).toContain('3. Barbe — 20 min · 12 €');
    expect(out).toContain('npm run simulate -- choix <numéro>');

    const [row] = await db.select().from(outboundMessages);
    expect(row).toMatchObject({ status: 'simule', category: 'service', type: 'list', purpose: 'conversation' });
    // Faux wamid : permet de simuler ensuite un webhook de statut (npm run simulate -- statut dernier).
    expect(row?.wamid).toMatch(/^wamid\.SIMU\./);
  });

  it('note les options du dernier message pour `npm run simulate -- choix N` (numéro non écrit en clair)', async () => {
    await post(textWebhook({ from: '33612345678' }));
    expect(readLastOptions('33612345678', dir)?.map((o) => o.title)).toEqual(['Coupe', 'Coupe + barbe', 'Barbe']);
    expect(readLastOptions('33600000000', dir)).toBeNull();
    expect(readFileSync(join(dir, 'derniers-messages.json'), 'utf8')).not.toContain('33612345678');
  });

  it('numérote aussi les boutons', () => {
    const payload = buildPayload('33612345678', {
      type: 'buttons',
      body: 'Samedi 19 déc. à 14h, coupe, c’est bon ?',
      buttons: [
        { id: 'oui:x', title: 'Oui' },
        { id: 'changer', title: 'Changer' },
      ],
    });
    expect(describePayload(payload)).toContain('1 [Oui]  2 [Changer]');
  });

  it('un clic sur [Annuler] sans RDV affiche le 1er message avec l’explication', async () => {
    await post(buttonWebhook({ id: 'menu_annuler', title: 'Annuler' }));
    expect(printed[0]).toContain("Tu n'as pas de RDV à venir.");
  });

  it('la phrase RGPD n’est pas marquée « envoyée » en simulation', async () => {
    await post(textWebhook());
    const [client] = await db.select().from(clients);
    expect(client?.rgpdNoticeSentAt).toBeNull();
  });

  it('masque les numéros', () => {
    expect(maskPhone('33612345678')).toBe('3361…78');
    expect(maskPhone('123')).toBe('…');
  });
});

describe('lecture de la configuration', () => {
  const base = {
    DATABASE_URL: 'postgres://x',
    GRAPH_API_VERSION: 'v27.0',
    META_APP_SECRET: 's',
    WHATSAPP_VERIFY_TOKEN: 'v',
  };

  it('WHATSAPP_DRY_RUN=true : le token d’accès n’est pas obligatoire', () => {
    expect(readConfig({ ...base, WHATSAPP_DRY_RUN: 'true' }).whatsappDryRun).toBe(true);
  });

  it('WHATSAPP_DRY_RUN false ou absent : envoi réel, token obligatoire', () => {
    expect(() => readConfig({ ...base, WHATSAPP_DRY_RUN: 'false' })).toThrow(/WHATSAPP_ACCESS_TOKEN/);
    expect(readConfig({ ...base, WHATSAPP_ACCESS_TOKEN: 't' }).whatsappDryRun).toBe(false);
  });

  it('WHATSAPP_DRY_RUN : refuse une valeur ambiguë', () => {
    expect(() => readConfig({ ...base, WHATSAPP_DRY_RUN: 'oui' })).toThrow(/true ou false/);
  });

  it('MAX_BOT_MESSAGES_PER_BOOKING : 12 par défaut avec les boutons, 10 avec le formulaire, entier ≥ 3', () => {
    const dry = { ...base, WHATSAPP_DRY_RUN: 'true' };
    expect(readConfig(dry).maxBotMessagesPerBooking).toBe(12);
    expect(readConfig(dry).maxBotMessagesPerBookingForm).toBe(10);
    expect(readConfig({ ...dry, MAX_BOT_MESSAGES_PER_BOOKING: '8' }).maxBotMessagesPerBooking).toBe(8);
    expect(() => readConfig({ ...dry, MAX_BOT_MESSAGES_PER_BOOKING: '2' })).toThrow(/MAX_BOT_MESSAGES_PER_BOOKING/);
    expect(() => readConfig({ ...dry, MAX_BOT_MESSAGES_PER_BOOKING: 'beaucoup' })).toThrow(/MAX_BOT_MESSAGES_PER_BOOKING/);
  });
});
