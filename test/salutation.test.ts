/** Salutation miroir : le bot reprend la façon de dire bonjour du client. */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectGreeting } from '../src/bot/greeting.js';
import { clients, outboundMessages } from '../src/db/schema.js';
import { modeles } from '../src/messages/fr.js';
import { createHarness, type Harness } from './harness.js';

describe('détection', () => {
  it.each([
    ['salam', 'Salam'],
    ['slm', 'Salam'],
    ['Salam aleykoum frérot', 'Wa aleykoum salam'],
    ['assalamou aleykoum', 'Wa aleykoum salam'],
    ['salam alaykoum', 'Wa aleykoum salam'],
    ['wsh', 'Wesh'],
    ['wesh', 'Wesh'],
    ['shalom', 'Shalom'],
    ['bonjour', 'Bonjour'],
    ['bonsoir', 'Bonsoir'],
    ['yo', 'Yo'],
    ['hey', 'Hey'],
    ['cc', 'Cc'],
    ['coucou', 'Coucou'],
    // Lettres répétées, majuscules, accents, ponctuation
    ['wshhh', 'Wesh'],
    ['salaaam', 'Salam'],
    ['SALAM', 'Salam'],
    ['Bonjouuur !!', 'Bonjour'],
    ['yoooo', 'Yo'],
    ['ccc', 'Cc'],
    ['Bönjour', 'Bonjour'],
    ['salam, t’as de la place ?', 'Salam'],
  ])('« %s » → %s', (text, expected) => {
    expect(detectGreeting(text)).toBe(expected);
  });

  it.each(['Salut', 'allo', 'je veux un rdv', 'ccp', 'yop', 'bonjournée', 't’as de la place ? salam', '', '🙂'])(
    '« %s » : rien à reprendre',
    (text) => {
      expect(detectGreeting(text)).toBeNull();
    },
  );
});

describe('dans la conversation', () => {
  const SAMI = '33700000001';
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });
  const sami = () => h.client(SAMI, 'Sami');
  const later = (hours: number) => h.setNow(new Date(h.now.getTime() + hours * 3_600_000));

  it('premier message : « Wesh ! » ; mot inconnu : « Salut ! », sans rien reprendre d’autre', async () => {
    await sami().texte('wshhh');
    expect(sami().body()).toContain('Wesh ! Ici le WhatsApp de Karim');

    const other = h.client('33700000002', 'Momo');
    await other.texte('Allo chef bien ou quoi');
    expect(other.body()).toContain('Salut ! Ici le WhatsApp de Karim');
    expect(other.body()).not.toContain('chef');
  });

  it('client qui revient après 24 h : sa salutation est gardée en mémoire, et change avec lui', async () => {
    await sami().texte('salam');
    expect((await h.clientRow(SAMI)).greeting).toBe('Salam');
    later(30);
    await sami().texte('dispo ?');
    expect(sami().body()).toContain('Salam ! Ici le WhatsApp de Karim');
    later(30);
    await sami().texte('Bonsoir');
    expect(sami().body()).toContain('Bonsoir ! Ici le WhatsApp de Karim');
  });

  it('jamais dans un modèle', async () => {
    await sami().texte('wesh');
    await h.db.update(clients).set({ greeting: 'Wesh' }).where(eq(clients.waId, SAMI));
    for (const text of Object.values(modeles)) expect(JSON.stringify(text)).not.toMatch(/wesh|salam|shalom/i);
    const templates = (await h.db.select().from(outboundMessages)).filter((m) => m.type === 'template');
    expect(templates).toEqual([]);
  });
});
