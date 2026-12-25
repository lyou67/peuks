/** Formulaire WhatsApp, avec un salon inventé : chiffrement, limites de Meta, parcours complet. */
import { constants, createCipheriv, createDecipheriv, publicEncrypt, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { countPlaces } from '../src/agenda/slots.js';
import { parisDateTime } from '../src/agenda/time.js';
import { renderBanner } from '../src/flows/banner.js';
import { decryptFlowRequest, FlowDecryptError, generateFlowKey, publicPem, readFlowKey } from '../src/flows/crypto.js';
import { createEssaiServer, ESSAI_PATH, TOKEN_TTL_MS } from '../src/flows/essai.js';
import { attenteScreen, chosenHours, FORM_JSON, groupHours, horaireScreen, hourId, recapScreen, reserverScreen, tappedHour } from '../src/flows/form.js';
import { fr } from '../src/messages/fr.js';
import { signBody } from '../src/whatsapp/signature.js';

const SECRET = 'secret-test';
const key = readFlowKey(generateFlowKey());
const LUNDI = '2026-12-28';
const MARDI = '2026-12-29';
const at = (time: string, date = MARDI) => {
  const [h, m] = time.split(':').map(Number);
  return parisDateTime(date, h! * 60 + m!);
};
type Data = Record<string, any>;

/** Joue le téléphone : chiffre la requête, sait lire la réponse. */
function phone(body: object, pem = publicPem(key)) {
  const aes = randomBytes(16);
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-128-gcm', aes, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(body)), cipher.final(), cipher.getAuthTag()]);
  const payload = {
    encrypted_flow_data: data.toString('base64'),
    encrypted_aes_key: publicEncrypt({ key: pem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, aes).toString('base64'),
    initial_vector: iv.toString('base64'),
  };
  const read = (b64: string) => {
    const all = Buffer.from(b64, 'base64');
    const d = createDecipheriv('aes-128-gcm', aes, Buffer.from(iv.map((b) => b ^ 0xff)));
    d.setAuthTag(all.subarray(-16));
    return JSON.parse(Buffer.concat([d.update(all.subarray(0, -16)), d.final()]).toString());
  };
  return { payload, read };
}

let now: Date;
let done: string[];
let server: ReturnType<typeof createEssaiServer>;
beforeEach(() => {
  now = at('10:00', LUNDI);
  done = [];
  server = createEssaiServer({ privateKey: key, appSecret: SECRET, now: () => now });
});
afterEach(() => server.app.close());

async function call(body: object, opts: { pem?: string; signature?: string } = {}) {
  const p = phone({ version: '3.0', ...body }, opts.pem);
  const raw = JSON.stringify(p.payload);
  const res = await server.app.inject({
    method: 'POST',
    url: ESSAI_PATH,
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': opts.signature ?? signBody(raw, SECRET) },
    payload: raw,
  });
  return { status: res.statusCode, body: res.statusCode === 200 ? p.read(res.body) : null };
}
const newToken = () => server.newToken((m) => done.push(m));
const step = async (flow_token: string, data: object) => (await call({ action: 'data_exchange', flow_token, data })).body as { screen: string; data: Data };
/** Heures visibles, bloc par bloc. */
const blocs = (d: Data) =>
  [1, 2, 3, 4, 5, 6].filter((g) => d[`bloc${g}`]).map((g) => ({ titre: d[`titre${g}`], heures: d[`heures${g}`].map((h: Data) => h.title), choix: d[`choix${g}`] }));
const nbHeures = (d: Data) => blocs(d).reduce((n, b) => n + b.heures.length, 0);

describe('échange chiffré', () => {
  it('répond au contrôle de santé de Meta', async () => {
    expect(await call({ action: 'ping' })).toEqual({ status: 200, body: { data: { status: 'active' } } });
  });
  it('mauvaise signature : 432 ; chiffré avec une autre clé : 421', async () => {
    expect((await call({ action: 'ping' }, { signature: 'sha256=' + '0'.repeat(64) })).status).toBe(432);
    expect((await call({ action: 'ping' }, { pem: publicPem(readFlowKey(generateFlowKey())) })).status).toBe(421);
    expect(() => decryptFlowRequest({}, key)).toThrow(FlowDecryptError);
  });
  it('jeton inconnu ou expiré : 427', async () => {
    expect((await call({ action: 'INIT', flow_token: 'inconnu' })).status).toBe(427);
    const token = newToken();
    now = new Date(now.getTime() + TOKEN_TTL_MS + 1);
    expect((await call({ action: 'INIT', flow_token: token })).status).toBe(427);
  });
});

describe('parcours', () => {
  it('barber et prestation → jour et heure → récap → confirmer, puis le jeton ne sert plus', async () => {
    const token = newToken();
    const first = (await call({ action: 'INIT', flow_token: token })).body;
    expect(first.screen).toBe('RESERVER');
    expect(first.data.prestations[0]).toMatchObject({ title: 'Dégradé', description: '30 min', metadata: '20 €' });

    let r = await step(token, { etape: 'prestation', barber: 'karim', prestation: 'degrade', supplements: ['contours'] });
    expect(r.screen).toBe('HORAIRE');
    r = await step(token, { etape: 'jour', jour: [r.data.jour[0], MARDI] });
    expect(r.data.jour).toEqual([MARDI]);
    const heure = hourId(at('13:30'));
    r = await step(token, { etape: 'choix', heures: [heure] });
    r = await step(token, { etape: 'heure', heure2: [heure] });
    expect(r.screen).toBe('RECAP');
    expect(r.data.recap).toContain('# 13h30');
    expect(r.data.recap).toContain('Dégradé + Contours');
    expect(r.data.recap).toContain('**40 min**');
    expect(r.data.recap).toContain('**25 €**');
    expect(done).toEqual([]);

    expect((await step(token, { etape: 'confirmer' })).screen).toBe('SUCCESS');
    expect(done).toEqual(["*C'est calé ✅*\nMardi 29 décembre à 13h30\nDégradé + Contours avec Karim · 25 €"]);
    // Double appui : refusé, un seul message.
    expect((await call({ action: 'data_exchange', flow_token: token, data: { etape: 'confirmer' } })).status).toBe(427);
    expect(done).toHaveLength(1);
  });

  it('changer de barber : ses suppléments seulement', async () => {
    const token = newToken();
    expect((await call({ action: 'INIT', flow_token: token })).body.data.a_supplements).toBe(true);
    expect((await step(token, { etape: 'barber', barber: 'yanis', prestation: 'barbe' })).data).toMatchObject({
      a_supplements: false,
      barber: 'yanis',
      prestation: 'barbe',
    });
  });

  it('10 heures au plus, puis toutes', async () => {
    const token = newToken();
    await step(token, { etape: 'prestation', barber: 'yanis', prestation: 'degrade' });
    const jour = '2026-12-31';
    const r = await step(token, { etape: 'jour', jour: [jour] });
    expect(nbHeures(r.data)).toBe(10);
    expect(r.data.toutes_visible).toBe(true);
    const all = await step(token, { etape: 'toutes' });
    expect(nbHeures(all.data)).toBeGreaterThan(10);
    expect(all.data.toutes_visible).toBe(false);
  });

  it('une seule heure reste cochée, même dans un autre bloc', async () => {
    const token = newToken();
    await step(token, { etape: 'prestation', barber: 'karim', prestation: 'degrade' });
    await step(token, { etape: 'jour', jour: [MARDI] });
    const [a, b] = [hourId(at('14:00')), hourId(at('19:00'))];
    await step(token, { etape: 'choix', heures: [a] });
    const r = await step(token, { etape: 'choix', heures: [b] });
    expect(blocs(r.data).flatMap((x) => x.choix)).toEqual([b]);
    expect((await step(token, { etape: 'heure', heure2: [a], heure3: [b] })).data.error_message).toBe(fr.formulaire.uneSeuleHeure);
    expect((await step(token, { etape: 'heure' })).data.error_message).toBe(fr.formulaire.choisisUneHeure);
  });

  it('jour complet : cliquable, mène à la liste d’attente, et le retour garde le jour d’avant', async () => {
    const token = newToken();
    await step(token, { etape: 'prestation', barber: 'karim', prestation: 'degrade' });
    const r = await step(token, { etape: 'jour', jour: [MARDI] });
    const complet = r.data.jours.find((j: Data) => j.title.includes('complet'));
    expect(complet).toMatchObject({ id: '2026-12-30', title: 'Mer. 30 · complet' });
    expect(complet.enabled).toBeUndefined();
    expect((await step(token, { etape: 'jour', jour: [MARDI, complet.id] })).screen).toBe('ATTENTE');
    expect((await call({ action: 'BACK', flow_token: token })).body.data.jour).toEqual([MARDI]);
    await step(token, { etape: 'jour', jour: [MARDI, complet.id] });
    expect((await step(token, { etape: 'attente', plage: 'soir' })).screen).toBe('SUCCESS');
    expect(done).toEqual([fr.formulaire.enAttente('Karim', '2026-12-30')]);
  });

  it('« Plus de jours » : 20 boutons au plus', async () => {
    const token = newToken();
    const r = await step(token, { etape: 'prestation', barber: 'karim', prestation: 'degrade' });
    expect(r.data.jours).toHaveLength(8);
    const plus = (await step(token, { etape: 'jour', jour: [r.data.jour[0], 'plus'] })).data.jours;
    expect(plus.length).toBeGreaterThan(8);
    expect(plus.length).toBeLessThanOrEqual(20);
  });

  it('créneau pris entre-temps : d’autres heures, sans quitter le formulaire', async () => {
    const token = newToken();
    await step(token, { etape: 'prestation', barber: 'karim', prestation: 'degrade' });
    await step(token, { etape: 'jour', jour: [MARDI] });
    const heure = hourId(at('17:00'));
    expect((await step(token, { etape: 'heure', heure2: [heure] })).screen).toBe('RECAP');
    const r = await step(token, { etape: 'confirmer' });
    expect(r.screen).toBe('HORAIRE');
    expect(r.data.error_message).toBe(fr.formulaire.vientDEtrePris);
    expect(blocs(r.data).flatMap((b) => b.heures)).not.toContain('17h');
    expect(done).toEqual([]);
  });
});

describe('mise en forme', () => {
  const horaire = (hours: Date[], places = 9) =>
    horaireScreen({ today: LUNDI, days: [{ date: MARDI, full: false }], moreDays: true, day: MARDI, hours, moreHours: false, places }).data as Data;

  it('Matin, Après-midi, Soir ; une heure seule rejoint le bloc voisin ; 20 par bloc au plus', () => {
    const g = (...h: string[]) => groupHours(h.map((x) => at(x))).map((b) => [b.title, b.hours.length]);
    expect(g('09:30', '10:00', '14:00', '17:00', '18:00', '19:00')).toEqual([['Matin', 2], ['Après-midi', 2], ['Soir', 2]]);
    expect(g('11:00', '14:00', '15:00')).toEqual([['Matin et après-midi', 3]]);
    expect(g('14:00', '15:00', '19:00')).toEqual([['Après-midi et soir', 3]]);
    const many = Array.from({ length: 24 }, (_, i) => new Date(at('12:00').getTime() + i * 15 * 60_000));
    expect(groupHours(many).map((b) => b.hours.length)).toEqual([12, 12]);
  });

  it('une seule heure libre : Meta veut 2 boutons au moins, on la montre autrement', () => {
    const d = horaire([at('14:00')], 1);
    expect(d).toMatchObject({ une_seule: true, bloc1: false, note: 'Demain : plus qu’une place' });
    expect(chosenHours({ seule: d.seule[0].id })).toEqual([hourId(at('14:00'))]);
  });

  it('places : dites à partir de 3, jamais au-dessus', () => {
    const hours = [at('14:00'), at('15:00')];
    expect(horaire(hours, 3)).toMatchObject({ a_note: true, note: 'Demain : plus que 3 places' });
    expect(horaire(hours, 4)).toMatchObject({ a_note: false, note: '-' });
    expect(countPlaces([at('14:00'), at('14:15'), at('14:30'), at('16:00')], 30)).toBe(3);
  });

  it('retoucher une heure', () => {
    expect(tappedHour(['a', 'b'], 'a')).toBe('b');
    expect(tappedHour([], 'a')).toBe('');
    expect(tappedHour(undefined, '')).toBe('');
  });

  it('un seul barber : la question « Avec qui ? » est cachée', () => {
    const base = { salon: 'S', banner: 'x', today: LUNDI, barberId: 'k', services: [{ id: 'c', name: 'Coupe', minutes: 30, cents: 2000 }], supplements: [] };
    const k = { id: 'k', name: 'Karim', next: null };
    expect(reserverScreen({ ...base, barbers: [k] }).data).toMatchObject({ plusieurs_barbers: false, a_supplements: false });
    expect(reserverScreen({ ...base, barbers: [k, { ...k, id: 'y' }] }).data).toMatchObject({ plusieurs_barbers: true });
  });

  it('premier créneau du barber', () => {
    const { des } = fr.formulaire;
    expect(des(at('16:00', LUNDI), LUNDI)).toBe('Dès 16h aujourd’hui');
    expect(des(at('09:30'), LUNDI)).toBe('Dès demain 9h30');
    expect(des(null, LUNDI)).toBe('Complet en ce moment');
  });
});

describe('limites de Meta', () => {
  it('chaque donnée envoyée est déclarée, et aucune ne manque (sinon Meta refuse l’écran)', () => {
    const declared = Object.fromEntries(FORM_JSON.screens.map((s) => [s.id, Object.keys(s.data).sort()]));
    const service = { id: 'c', name: 'Coupe', minutes: 30, cents: 2000 };
    const screens = [
      reserverScreen({ salon: 'S', banner: 'x', today: LUNDI, barbers: [], barberId: '', services: [service], supplements: [] }),
      horaireScreen({ today: LUNDI, days: [], moreDays: false, day: MARDI, hours: [], moreHours: false, places: 0 }),
      recapScreen({ salon: 'S', banner: 'x', start: at('14:00'), barber: 'Karim', services: ['Coupe'], minutes: 30, cents: 2000 }),
      attenteScreen('Karim', MARDI),
    ];
    for (const s of screens) expect(Object.keys(s.data ?? {}).sort()).toEqual(declared[s.screen]);
  });

  it('longueur des textes', () => {
    const t = fr.formulaire;
    for (const s of [t.continuer, t.confirmer, t.prevenir]) expect(s.length).toBeLessThanOrEqual(35);
    for (const s of [t.avecQui, t.quoi, t.supplements, t.derniereHeure, t.quelMoment, t.bouton, ...Object.values(t.plages)]) expect(s.length).toBeLessThanOrEqual(30);
    expect(t.toutesLesHeures.length).toBeLessThanOrEqual(25);
    expect(t.secours.length).toBeLessThanOrEqual(60);
    expect(t.complet('Un prénom très très long', '2026-12-30').length).toBeLessThanOrEqual(80);
  });

  it('la bannière reste légère, même avec un nom long', () => {
    const png = Buffer.from(renderBanner({ salon: 'Le Grand Salon des Barbiers de la République' }), 'base64');
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.length).toBeLessThan(100_000);
  });
});
