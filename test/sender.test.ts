import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/client.js';
import { outboundMessages } from '../src/db/schema.js';
import { createGraphApi } from '../src/whatsapp/graph-api.js';
import { WhatsAppLimitError } from '../src/whatsapp/limits.js';
import { buildPayload } from '../src/whatsapp/payloads.js';
import { createSender } from '../src/whatsapp/sender.js';
import { createTestDb, fakeGraphApi, seedBarber } from './helpers.js';

describe('construction des messages (limites Meta)', () => {
  const to = '33600000001';

  it('refuse plus de 3 boutons', () => {
    const buttons = ['a', 'b', 'c', 'd'].map((x) => ({ id: x, title: x }));
    expect(() => buildPayload(to, { type: 'buttons', body: 'Choisis', buttons })).toThrow(WhatsAppLimitError);
  });

  it('refuse un titre de bouton de plus de 20 caractères', () => {
    expect(() =>
      buildPayload(to, { type: 'buttons', body: 'Choisis', buttons: [{ id: 'x', title: 'Un bouton beaucoup trop long' }] }),
    ).toThrow(/max 20/);
  });

  it('refuse un texte de message à boutons de plus de 1024 caractères', () => {
    expect(() =>
      buildPayload(to, { type: 'buttons', body: 'a'.repeat(1025), buttons: [{ id: 'x', title: 'Ok' }] }),
    ).toThrow(/max 1024/);
  });

  it('construit une liste interactive valide', () => {
    const p = buildPayload(to, {
      type: 'list',
      body: 'Choisis ton créneau',
      buttonLabel: 'Voir les créneaux',
      sections: [{ rows: [{ id: 'c1', title: '14h00', description: 'Coupe' }] }],
    });
    expect(p).toMatchObject({
      type: 'interactive',
      interactive: { type: 'list', action: { button: 'Voir les créneaux', sections: [{ rows: [{ id: 'c1', title: '14h00' }] }] } },
    });
  });

  it('refuse une liste de plus de 10 lignes', () => {
    const rows = Array.from({ length: 11 }, (_, i) => ({ id: `r${i}`, title: `${i}h` }));
    expect(() => buildPayload(to, { type: 'list', body: 'x', buttonLabel: 'Voir', sections: [{ rows }] })).toThrow(/10 lignes/);
  });
});

describe('envoi + enregistrement dans outbound_messages', () => {
  let db: Db;
  let from: { id: string; phoneNumberId: string };
  beforeEach(async () => {
    ({ db } = await createTestDb());
    const { number } = await seedBarber(db);
    from = { id: number.id, phoneNumberId: number.phoneNumberId };
  });

  it('enregistre chaque envoi avec sa catégorie, son type, sa clé et le wamid', async () => {
    const meta = fakeGraphApi();
    const sender = createSender(db, meta.api);
    for (const content of [
      { type: 'text' as const, body: 'Salut' },
      { type: 'buttons' as const, body: 'Choisis', buttons: [{ id: 'a', title: 'A' }] },
      { type: 'list' as const, body: 'Choisis', buttonLabel: 'Voir', sections: [{ rows: [{ id: 'r', title: 'R' }] }] },
    ]) {
      const r = await sender.send({ from, to: '33600000001', category: 'service', messageKey: `test_${content.type}`, content });
      expect(r.ok).toBe(true);
    }
    const rows = await db.select().from(outboundMessages);
    expect(rows.map((r) => [r.type, r.category, r.messageKey, r.status])).toEqual([
      ['text', 'service', 'test_text', 'sent'],
      ['buttons', 'service', 'test_buttons', 'sent'],
      ['list', 'service', 'test_list', 'sent'],
    ]);
    expect(rows.every((r) => r.wamid?.startsWith('wamid.'))).toBe(true);
  });

  it('un message hors limites n’est ni envoyé ni enregistré', async () => {
    const meta = fakeGraphApi();
    const sender = createSender(db, meta.api);
    await expect(
      sender.send({ from, to: '1', category: 'service', messageKey: 'x', content: { type: 'text', body: '' } }),
    ).rejects.toThrow(WhatsAppLimitError);
    expect(meta.sent).toHaveLength(0);
    expect(await db.select().from(outboundMessages)).toHaveLength(0);
  });
});

describe('appel HTTP à Meta', () => {
  it('appelle la bonne URL avec la version GRAPH_API_VERSION et le token', async () => {
    let called: { url: string; init: RequestInit } | undefined;
    const api = createGraphApi({
      version: 'v27.0',
      accessToken: 'TOKEN',
      fetchFn: async (url, init) => {
        called = { url: String(url), init: init! };
        return new Response(JSON.stringify({ messages: [{ id: 'wamid.OK' }] }), { status: 200 });
      },
    });
    await expect(api.sendMessage('123', { a: 1 })).resolves.toEqual({ wamid: 'wamid.OK', simulated: false });
    expect(called?.url).toBe('https://graph.facebook.com/v27.0/123/messages');
    expect((called?.init.headers as Record<string, string>).Authorization).toBe('Bearer TOKEN');
  });

  it('remonte le code d’erreur de Meta', async () => {
    const api = createGraphApi({
      version: 'v27.0',
      accessToken: 'T',
      fetchFn: async () => new Response(JSON.stringify({ error: { message: 'Invalid token', code: 190 } }), { status: 401 }),
    });
    await expect(api.sendMessage('123', {})).rejects.toMatchObject({ code: '190', httpStatus: 401 });
  });
});
