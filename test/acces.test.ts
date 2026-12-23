/**
 * Les accès : une personne, un lien, des onglets selon le rôle.
 *
 * Yanis = gérant qui coupe, salon de salariés (Karim). Nail = gérant qui ne coupe pas, salon de
 * loueurs (Younes). Vraie app Fastify + Postgres en mémoire.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { linkManagerBarber, removeFromTeam, setBarberStatus } from '../src/agenda/staff.js';
import { parisDateTime } from '../src/agenda/time.js';
import { buildApp, type App } from '../src/app.js';
import type { Db } from '../src/db/client.js';
import {
  accessLinks,
  appointments,
  barbers,
  clients,
  salons,
  services,
  timeBlocks,
  waitlistEntries,
  whatsappNumbers,
  workingHours,
} from '../src/db/schema.js';
import { planTestSalon } from '../src/db/test-salon.js';
import { buildSummaryMessages } from '../src/summary/job.js';
import { periodEndingOn } from '../src/summary/period.js';
import { createAccessLink, SESSION_DAYS } from '../src/web/access.js';
import { createSender } from '../src/whatsapp/sender.js';
import { createTestDb, fakeGraphApi, textWebhook } from './helpers.js';
import { createHmac } from 'node:crypto';

const SECRET = 'une-cle-de-session-de-test-assez-longue-pour-passer';
const DAY = '2026-12-19'; // samedi
let now = parisDateTime(DAY, 14 * 60 + 5);

let db: Db;
let app: App;
let meta: ReturnType<typeof fakeGraphApi>;

interface Person {
  id: string;
  numberId: string;
  phoneNumberId: string;
}
let salonYanis: string;
let salonNail: string;
let yanis: Person;
let karim: Person;
let younes: Person;

async function addSalon(name: string): Promise<string> {
  const [s] = await db.insert(salons).values({ name }).returning();
  return s!.id;
}

/** Un barber avec son numéro, une prestation « Coupe » et des horaires du mardi au samedi. */
async function addBarber(salonId: string, firstName: string, status: 'salarie' | 'loueur' = 'salarie'): Promise<Person> {
  const [b] = await db.insert(barbers).values({ salonId, firstName, status }).returning();
  const phoneNumberId = `tel-${firstName}`;
  const [n] = await db
    .insert(whatsappNumbers)
    .values({ phoneNumberId, displayPhoneNumber: `+33 6 00 00 00 ${firstName.length}`, barberId: b!.id, kind: 'test' })
    .returning();
  await db.insert(services).values({ barberId: b!.id, name: 'Coupe', durationMinutes: 30, priceCents: 2000 });
  await db.insert(workingHours).values([2, 3, 4, 5, 6].map((weekday) => ({ barberId: b!.id, weekday, startTime: '10:00', endTime: '19:00' })));
  return { id: b!.id, numberId: n!.id, phoneNumberId };
}

beforeEach(async () => {
  now = parisDateTime(DAY, 14 * 60 + 5);
  ({ db } = await createTestDb());
  salonYanis = await addSalon('Salon Yanis');
  salonNail = await addSalon('Salon Nail');
  yanis = await addBarber(salonYanis, 'Yanis');
  karim = await addBarber(salonYanis, 'Karim');
  younes = await addBarber(salonNail, 'Younes', 'loueur');
  await linkManagerBarber(db, { salonId: salonYanis, barberId: yanis.id, now });
  meta = fakeGraphApi();
  app = buildApp({
    db,
    sender: createSender(db, meta.api),
    metaAppSecret: 'x',
    whatsappVerifyToken: 'y',
    logLevel: 'silent',
    now: () => now,
    sessionSecret: SECRET,
    publicBaseUrl: 'https://peuks.test',
  });
});

afterEach(async () => {
  await app.close();
});

async function login(token: string): Promise<string> {
  const res = await app.inject({ method: 'GET', url: `/b/${token}` });
  expect(res.statusCode).toBe(303);
  return String(res.headers['set-cookie']).split(';')[0]!;
}
const asManager = async (salonId: string) => login((await createAccessLink(db, { role: 'gerant', salonId })).token);
const asBarber = async (salonId: string, barberId: string) => login((await createAccessLink(db, { role: 'barber', salonId, barberId })).token);

const get = (url: string, cookie?: string) => app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
const post = (url: string, form: Record<string, string>, cookie?: string) =>
  app.inject({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) },
    payload: new URLSearchParams(form).toString(),
  });

/** Onglets du bas, dans l'ordre. */
const tabs = (page: string) =>
  [...(/<nav class="tabbar">(.*?)<\/nav>/s.exec(page)?.[1] ?? '').matchAll(/<\/i>([^<]+)<\/a>/g)].map((m) => m[1]);
/** Ce qui est écrit dans l'en-tête : « Salon Yanis · gérant ». */
const header = (page: string) => (/<h1>(.*?)<\/h1>/s.exec(page)?.[1] ?? '').replace(/<[^>]+>/g, '');
const barberRow = async (id: string) => (await db.select().from(barbers).where(eq(barbers.id, id)))[0]!;
const activeLinks = (barberId: string) =>
  db.select().from(accessLinks).where(and(eq(accessLinks.barberId, barberId), isNull(accessLinks.revokedAt)));

async function addAppt(barber: Person, hour: number, firstName = 'Sami', day = DAY, waId = `3360000${hour}${day.slice(8)}`) {
  const [c] = await db.insert(clients).values({ whatsappNumberId: barber.numberId, waId, firstName }).returning();
  const [a] = await db
    .insert(appointments)
    .values({ barberId: barber.id, clientId: c!.id, startsAt: parisDateTime(day, hour * 60), endsAt: parisDateTime(day, hour * 60 + 30), status: 'confirme' })
    .returning();
  return a!;
}

/** Message d'un client sur ce numéro, à travers le vrai webhook. Renvoie ce que le bot a répondu. */
async function says(phoneNumberId: string, from: string, text: string): Promise<string> {
  const before = meta.sent.length;
  const body = JSON.stringify(textWebhook({ phoneNumberId, from, text, name: 'Client', wamid: `wamid.${from}.${before}.${text}` }));
  const signature = `sha256=${createHmac('sha256', 'x').update(body).digest('hex')}`;
  await app.inject({ method: 'POST', url: '/webhook', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature }, payload: body });
  await app.drainBackground();
  return JSON.stringify(meta.sent.slice(before).map((m) => m.payload));
}

// ---------------------------------------------------------------------------

describe('onglets et rôle affiché', () => {
  it('gérant qui coupe : un seul lien, cinq onglets, il arrive sur SON planning', async () => {
    const cookie = await asManager(salonYanis);
    // L'icône de l'app ouvre /ecran : son planning arrive directement, sans redirection.
    const arrivee = await get('/ecran', cookie);
    expect(arrivee.statusCode).toBe(200);
    const page = (await get(`/ecran/barber/${yanis.id}`, cookie)).body;
    expect(header(arrivee.body)).toBe(header(page));
    expect(tabs(arrivee.body)).toEqual(tabs(page));
    expect(tabs(page)).toEqual(['Mon planning', 'Équipe', 'Salon', 'Bilan', 'Réglages']);
    expect(header(page)).toBe('Salon Yanis · gérant');
    for (const url of ['/ecran/equipe', '/ecran/salon', '/ecran/bilan', '/ecran/reglages']) expect((await get(url, cookie)).statusCode).toBe(200);
    // Il est « lui-même » sur sa fiche : horaires, imprévu.
    expect((await post(`/ecran/barber/${yanis.id}/horaires`, { j6: '10h-18h' }, cookie)).headers.location).toBe('/ecran/reglages?ok=horaires');
    expect((await post(`/ecran/barber/${yanis.id}/imprevu`, { jour: DAY, debut: '17:00', fin: '18:00' }, cookie)).statusCode).toBe(303);
    expect((await get('/ecran/reglages', cookie)).body).toContain('Je coupe aussi : oui');
  });

  it('salon de salariés : « Ton équipe » sans la fiche du gérant, pas de bloc « Fauteuils loués »', async () => {
    const page = (await get('/ecran/equipe', await asManager(salonYanis))).body;
    expect(page).toContain('Ton équipe');
    expect(page).toContain("Accès de Karim à l'app");
    expect(page).not.toContain(`/ecran/barber/${yanis.id}/reglages`);
    expect(page).not.toContain('Fauteuils loués');
  });

  it('gérant qui ne coupe pas, salon de loueurs : pas de « Mon planning », seulement prénom et %', async () => {
    const cookie = await asManager(salonNail);
    expect((await get('/ecran', cookie)).headers.location).toBe('/ecran/equipe');
    await addAppt(younes, 16, 'Client secret');
    const page = (await get('/ecran/equipe', cookie)).body;
    expect(tabs(page)).toEqual(['Équipe', 'Salon', 'Bilan', 'Réglages']);
    expect(page).toContain('Fauteuils loués');
    expect(page).toContain('Younes');
    expect(page).toMatch(/\d+ %/);
    for (const secret of [younes.id, 'Client secret', 'Ton équipe', 'Activer le report']) expect(page).not.toContain(secret);
    const bilan = (await get('/ecran/bilan', cookie)).body;
    expect(bilan).toContain('Fauteuils loués');
    for (const secret of [younes.id, 'Client secret', 'RDV pris par Peuks', 'Toi :']) expect(bilan).not.toContain(secret);
    expect((await get('/ecran/reglages', cookie)).body).toContain('Je coupe aussi : non');
  });

  it('salon mixte : les deux blocs ; le bilan donne l’équipe, « Toi » et les % des loueurs', async () => {
    const nolan = await addBarber(salonYanis, 'Nolan', 'loueur');
    const cookie = await asManager(salonYanis);
    const page = (await get('/ecran/equipe', cookie)).body;
    expect(page).toContain('Ton équipe');
    expect(page).toContain('Fauteuils loués');
    expect(page).not.toContain(nolan.id);
    const bilan = (await get('/ecran/bilan', cookie)).body;
    expect(bilan).toContain('Ton équipe');
    expect(bilan).toContain('Toi : 0 RDV, 0 lapin');
    expect(bilan).toContain('Fauteuils loués');
    expect(bilan).not.toContain(nolan.id);
  });

  it('salarié : Mon planning et Réglages ; ses prix sont en lecture seule', async () => {
    const cookie = await asBarber(salonYanis, karim.id);
    const page = (await get(`/ecran/barber/${karim.id}`, cookie)).body;
    expect(tabs(page)).toEqual(['Mon planning', 'Réglages']);
    expect(header(page)).toBe('Karim · barber');
    const settings = (await get('/ecran/reglages', cookie)).body;
    expect(settings).toContain('réglés par le gérant');
    expect(settings).toContain('Envoyer un nouveau lien');
    expect(settings).not.toContain('Je coupe aussi');
    // Il gère seul retards, blocages et imprévus.
    expect((await post(`/ecran/barber/${karim.id}/retard`, { kind: 'plus_10' }, cookie)).statusCode).toBe(303);
    expect((await post(`/ecran/barber/${karim.id}/bloquer`, { jour: DAY, debut: '17:00', fin: '18:00' }, cookie)).statusCode).toBe(303);
    expect((await post(`/ecran/barber/${karim.id}/imprevu`, { jour: DAY, debut: '18:00', fin: '19:00' }, cookie)).statusCode).toBe(303);
  });

  it('loueur : Mon planning, Bilan et Réglages ; il règle tout', async () => {
    const cookie = await asBarber(salonNail, younes.id);
    const page = (await get(`/ecran/barber/${younes.id}`, cookie)).body;
    expect(tabs(page)).toEqual(['Mon planning', 'Bilan', 'Réglages']);
    expect(header(page)).toBe('Younes · barber');
    const bilan = (await get('/ecran/bilan', cookie)).body;
    expect(bilan).toContain('Tes chiffres');
    expect(bilan).not.toContain('Ton WhatsApp perso');
    expect((await post(`/ecran/barber/${younes.id}/prestations`, { nom: 'Barbe', duree: '20', prix: '12', actif: 'on' }, cookie)).statusCode).toBe(303);
  });
});

// ---------------------------------------------------------------------------

/** Toutes les adresses qui touchent l'agenda ou les réglages d'un barber. */
function barberUrls(id: string): [('GET' | 'POST'), string, Record<string, string>][] {
  const g = (path: string): ['GET', string, Record<string, string>] => ['GET', `/ecran/barber/${id}${path}`, {}];
  const p = (path: string, form: Record<string, string> = {}): ['POST', string, Record<string, string>] => ['POST', `/ecran/barber/${id}${path}`, form];
  return [
    g(''),
    g('/reglages'),
    p('/retard', { kind: 'plus_10' }),
    p('/retard/prevenu', { rdv: id }),
    p('/retard-client', { rdv: id, heure: '1', choix: 'reprend_rdv' }),
    p('/bloquer', { jour: DAY, journee: 'on' }),
    p('/debloquer', { bloc: id }),
    p('/imprevu', { jour: DAY, journee: 'on', confirme: '1' }),
    p('/imprevu/prevenu', { jour: DAY, rdv: id }),
    p('/presence', { jour: DAY, rdv: id, resultat: 'lapin' }),
    p('/horaires', { j6: '10h-19h' }),
    p('/reglages', { ecart: '30', delai: '60' }),
    p('/verif', { perso: '0612345678' }),
    p('/prestations', { nom: 'Pirate', duree: '30', prix: '1', actif: 'on' }),
    p('/report', { envoyer: 'on', recevoir: 'on' }),
    p('/fiche', { paiement: 'x' }),
  ];
}

const managerUrls = (barberId: string): [('GET' | 'POST'), string, Record<string, string>][] => [
  ['GET', '/ecran/equipe', {}],
  ['GET', '/ecran/salon', {}],
  ['POST', '/ecran/salon/fiche', { adresse: 'pirate' }],
  ['POST', '/ecran/salon/report', { report: 'on' }],
  ['POST', '/ecran/salon/bilan', { heure: '21:00' }],
  ['POST', '/ecran/salon/liens', { barber: barberId, action: 'nouveau' }],
  ['POST', '/ecran/salon/liens', { barber: barberId, action: 'couper' }],
  ['POST', '/ecran/salon/depart', { barber: barberId, action: 'parti' }],
  ['POST', '/ecran/coupe', { actif: 'on', prenom: 'Pirate' }],
  ['POST', '/ecran/coupe', {}],
];

async function allForbidden(cookie: string, list: [('GET' | 'POST'), string, Record<string, string>][]) {
  for (const [method, url, form] of list) {
    const res = method === 'GET' ? await get(url, cookie) : await post(url, form, cookie);
    expect(res.statusCode, `${method} ${url} ${JSON.stringify(form)}`).toBe(403);
  }
}

async function snapshot() {
  return JSON.stringify([
    await db.select().from(salons).orderBy(salons.name),
    await db.select().from(barbers).orderBy(barbers.firstName),
    await db.select().from(services).orderBy(services.id),
    await db.select().from(workingHours).orderBy(workingHours.id),
    await db.select().from(timeBlocks),
    await db.select().from(appointments),
    (await db.select().from(accessLinks).where(isNull(accessLinks.revokedAt))).map((l) => l.barberId).sort(),
  ]);
}

describe('adresses interdites, appelées directement', () => {
  it('le gérant sur un loueur de SON salon : rien, pas même couper son accès', async () => {
    const nolan = await addBarber(salonYanis, 'Nolan', 'loueur');
    await createAccessLink(db, { role: 'barber', salonId: salonYanis, barberId: nolan.id });
    await addAppt(nolan, 16);
    const cookie = await asManager(salonYanis);
    const before = await snapshot();
    await allForbidden(cookie, barberUrls(nolan.id));
    await allForbidden(cookie, managerUrls(nolan.id).filter(([, url]) => url === '/ecran/salon/liens' || url === '/ecran/salon/depart'));
    expect(await snapshot()).toBe(before);
    expect(await activeLinks(nolan.id)).toHaveLength(1);
  });

  it('un gérant qui n’a que des loueurs, et le gérant d’un autre salon', async () => {
    await createAccessLink(db, { role: 'barber', salonId: salonNail, barberId: younes.id });
    const nail = await asManager(salonNail);
    const yanisCookie = await asManager(salonYanis);
    const before = await snapshot();
    await allForbidden(nail, barberUrls(younes.id));
    await allForbidden(nail, barberUrls(karim.id));
    await allForbidden(yanisCookie, barberUrls(younes.id));
    await allForbidden(nail, managerUrls(karim.id).filter(([, url]) => url === '/ecran/salon/liens' || url === '/ecran/salon/depart'));
    expect(await snapshot()).toBe(before);
  });

  it('un salarié : ni les autres plannings, ni les écrans du gérant, ni le bilan, ni ses propres prix', async () => {
    const cookie = await asBarber(salonYanis, karim.id);
    const before = await snapshot();
    await allForbidden(cookie, barberUrls(yanis.id));
    await allForbidden(cookie, barberUrls(younes.id));
    await allForbidden(cookie, managerUrls(karim.id));
    await allForbidden(cookie, [
      ['GET', '/ecran/bilan', {}],
      ['POST', `/ecran/barber/${karim.id}/horaires`, { j6: '10h-19h' }],
      ['POST', `/ecran/barber/${karim.id}/prestations`, { nom: 'Coupe', duree: '30', prix: '99' }],
      ['POST', `/ecran/barber/${karim.id}/reglages`, { ecart: '30', delai: '60' }],
      ['POST', `/ecran/barber/${karim.id}/report`, { envoyer: 'on' }],
      ['POST', `/ecran/barber/${karim.id}/fiche`, { paiement: 'x' }],
    ]);
    expect(await snapshot()).toBe(before);
  });

  it('un loueur : ni les autres, ni les écrans du gérant', async () => {
    const cookie = await asBarber(salonNail, younes.id);
    const before = await snapshot();
    await allForbidden(cookie, barberUrls(karim.id));
    await allForbidden(cookie, managerUrls(younes.id));
    expect(await snapshot()).toBe(before);
  });
});

// ---------------------------------------------------------------------------

describe('« Je coupe aussi »', () => {
  it('désactiver : refusé tant qu’il a des RDV à venir, et ils sont affichés', async () => {
    await addAppt(yanis, 16, 'Mehdi');
    const cookie = await asManager(salonYanis);
    const res = await post('/ecran/coupe', {}, cookie);
    expect(res.statusCode).toBe(409);
    expect(res.body).toContain('il reste 1 RDV à venir');
    expect(res.body).toContain('Mehdi');
    expect((await barberRow(yanis.id)).active).toBe(true);
  });

  it('désactivé : plus de planning, plus proposé aux clients, son numéro demande « Avec qui ? » ; puis retour', async () => {
    const cookie = await asManager(salonYanis);
    expect((await post('/ecran/coupe', {}, cookie)).headers.location).toBe('/ecran/reglages?ok=coupe_non');
    expect((await barberRow(yanis.id)).active).toBe(false);
    const page = (await get('/ecran/equipe', cookie)).body;
    expect(tabs(page)).toEqual(['Équipe', 'Salon', 'Bilan', 'Réglages']);
    // Ni « ancien de l'équipe » : c'est sa fiche à lui.
    expect(page).not.toContain('Anciens de l');

    const reply = await says(yanis.phoneNumberId, '33611111111', 'Salut');
    expect(reply).toContain('Karim');
    expect(reply).not.toContain('Yanis');

    expect((await post('/ecran/coupe', { actif: 'on' }, cookie)).headers.location).toBe('/ecran/reglages?ok=coupe_oui');
    expect((await barberRow(yanis.id)).active).toBe(true);
    expect(tabs((await get('/ecran/reglages', cookie)).body)).toContain('Mon planning');
  });

  it('sans fiche reliée : en créer une neuve, sans jamais pouvoir viser une fiche existante (URL directe)', async () => {
    const cookie = await asManager(salonNail);
    expect((await post('/ecran/coupe', { actif: 'on' }, cookie)).statusCode).toBe(400);
    // Un identifiant glissé dans le formulaire n'est jamais lu : ni le loueur, ni un barber d'ailleurs.
    const forged = { actif: 'on', prenom: 'Nail', barber: younes.id, barberId: karim.id, managerBarberId: younes.id };
    expect((await post('/ecran/coupe', forged, cookie)).statusCode).toBe(303);
    const [salon] = await db.select().from(salons).where(eq(salons.id, salonNail));
    expect([younes.id, karim.id]).not.toContain(salon!.managerBarberId);
    expect(await barberRow(salon!.managerBarberId!)).toMatchObject({ firstName: 'Nail', status: 'salarie', active: true, salonId: salonNail });
  });

  it('relier une fiche existante : Peuks seulement, même salon, jamais un loueur', async () => {
    await expect(linkManagerBarber(db, { salonId: salonNail, barberId: younes.id, now })).rejects.toThrow('loueur');
    await expect(linkManagerBarber(db, { salonId: salonNail, barberId: karim.id, now })).rejects.toThrow('pas dans ce salon');
    await expect(setBarberStatus(db, { barberId: yanis.id, status: 'loueur', now })).rejects.toThrow('gérant');
    await expect(createAccessLink(db, { role: 'barber', salonId: salonYanis, barberId: yanis.id })).rejects.toThrow('un seul lien');
  });

  it('relier coupe les anciens liens « barber » de la fiche : une personne, un lien', async () => {
    const old = await createAccessLink(db, { role: 'barber', salonId: salonYanis, barberId: karim.id });
    const cookie = await login(old.token);
    await linkManagerBarber(db, { salonId: salonYanis, barberId: karim.id, now });
    expect((await get(`/ecran/barber/${karim.id}`, cookie)).statusCode).toBe(401);
    expect((await get(`/b/${old.token}`)).statusCode).toBe(404);
  });

  it('bilan du dimanche : un seul message au gérant qui coupe, avec sa ligne « Toi »', async () => {
    await db.update(salons).set({ managerPhone: '33612345678' }).where(eq(salons.id, salonYanis));
    await db.update(barbers).set({ personalPhone: '33612345678' }).where(eq(barbers.id, yanis.id));
    await db.insert(clients).values({ whatsappNumberId: yanis.numberId, waId: '33600000009' });
    const [c] = await db.select().from(clients);
    await db.insert(appointments).values({
      barberId: yanis.id,
      clientId: c!.id,
      startsAt: parisDateTime(DAY, 17 * 60),
      endsAt: parisDateTime(DAY, 17 * 60 + 30),
      status: 'confirme',
      source: 'bot',
      createdAt: now,
    });
    const messages = await buildSummaryMessages(db, { salonId: salonYanis, period: periodEndingOn('2026-12-20'), lateCancelHours: 3 });
    expect(messages).toHaveLength(1);
    expect(messages[0]!.template.params.toi).toBe('1 RDV, 0 lapin');
  });
});

// ---------------------------------------------------------------------------

describe('« Il ne travaille plus ici » et « Retirer son accès »', () => {
  it('retirer son accès : la session se ferme, les clients peuvent toujours réserver', async () => {
    const karimCookie = await asBarber(salonYanis, karim.id);
    const cookie = await asManager(salonYanis);
    expect((await post('/ecran/salon/liens', { barber: karim.id, action: 'couper' }, cookie)).statusCode).toBe(303);
    expect((await get(`/ecran/barber/${karim.id}`, karimCookie)).statusCode).toBe(401);
    expect((await barberRow(karim.id)).active).toBe(true);
    expect(await says(karim.phoneNumberId, '33611111111', 'Salut')).toContain('Coupe');
  });

  it('refusé avec la liste s’il reste des RDV à venir', async () => {
    await addAppt(karim, 16, 'Mehdi');
    const res = await post('/ecran/salon/depart', { barber: karim.id, action: 'parti' }, await asManager(salonYanis));
    expect(res.statusCode).toBe(409);
    expect(res.body).toContain('Mehdi');
    expect((await barberRow(karim.id)).active).toBe(true);
  });

  it('parti : plus proposé, accès coupé, historique gardé ; réversible', async () => {
    const past = await addAppt(karim, 11, 'Ancien');
    const karimCookie = await asBarber(salonYanis, karim.id);
    const cookie = await asManager(salonYanis);
    expect((await post('/ecran/salon/depart', { barber: karim.id, action: 'parti' }, cookie)).headers.location).toBe('/ecran/equipe?ok=parti');
    expect((await barberRow(karim.id)).active).toBe(false);
    expect((await get(`/ecran/barber/${karim.id}`, karimCookie)).statusCode).toBe(401);
    expect(await activeLinks(karim.id)).toEqual([]);
    expect(await db.select().from(appointments).where(eq(appointments.id, past.id))).toHaveLength(1);
    expect((await get('/ecran/equipe', cookie)).body).toContain('Anciens de l');
    // Pas de nouveau lien tant qu'il n'est pas revenu.
    expect((await post('/ecran/salon/liens', { barber: karim.id, action: 'nouveau' }, cookie)).statusCode).toBe(409);
    // Son ancien numéro devient un numéro du salon.
    const reply = await says(karim.phoneNumberId, '33611111111', 'Salut');
    expect(reply).toContain('Yanis');
    expect(reply).not.toContain('Karim');

    expect((await post('/ecran/salon/depart', { barber: karim.id, action: 'revient' }, cookie)).statusCode).toBe(303);
    expect((await barberRow(karim.id)).active).toBe(true);
  });

  it('un loueur parti (script) : ses clients ne sont repris par personne', async () => {
    await db.insert(clients).values({ whatsappNumberId: younes.numberId, waId: '33622222222' });
    const [c] = await db.select().from(clients);
    await db.insert(waitlistEntries).values({
      salonId: salonNail,
      clientId: c!.id,
      wantedFrom: parisDateTime('2026-12-22', 14 * 60),
      wantedTo: parisDateTime('2026-12-22', 19 * 60),
      expiresAt: parisDateTime('2026-12-22', 19 * 60),
    });
    expect(await removeFromTeam(db, { barberId: younes.id, now })).toEqual({ ok: true });
    expect((await db.select().from(waitlistEntries))[0]!.status).toBe('annulee');
    expect(await says(younes.phoneNumberId, '33622222222', 'Salut')).toBe('[]');
  });
});

// ---------------------------------------------------------------------------

describe('statut : un script Peuks seulement', () => {
  it('passer loueur coupe ses liens ; le gérant perd tout accès ; le numéro des liens suit', async () => {
    const link = await createAccessLink(db, { role: 'barber', salonId: salonYanis, barberId: karim.id });
    const cookie = await asManager(salonYanis);
    expect((await get(`/ecran/barber/${karim.id}`, cookie)).statusCode).toBe(200);
    const res = await setBarberStatus(db, { barberId: karim.id, status: 'loueur', now });
    expect(res.revokedLinks).toBe(1);
    expect((await get(`/b/${link.token}`)).statusCode).toBe(404);
    expect((await get(`/ecran/barber/${karim.id}`, cookie)).statusCode).toBe(403);
    // Nouveau lien par Peuks (npm run barber:lien).
    const karimCookie = await asBarber(salonYanis, karim.id);
    expect(tabs((await get(`/ecran/barber/${karim.id}`, karimCookie)).body)).toContain('Bilan');
  });
});

// ---------------------------------------------------------------------------

describe('son propre lien et app sur iPhone', () => {
  it.each(['gérant', 'salarié', 'loueur'])('%s : renouveler son lien coupe l’ancien, l’appareil reste connecté', async (who) => {
    const role =
      who === 'gérant'
        ? { role: 'gerant' as const, salonId: salonYanis }
        : who === 'salarié'
          ? { role: 'barber' as const, salonId: salonYanis, barberId: karim.id }
          : { role: 'barber' as const, salonId: salonNail, barberId: younes.id };
    const old = await createAccessLink(db, role);
    const other = await login(old.token);
    const mine = await login(old.token);
    const res = await post('/ecran/mon-lien', {}, mine);
    expect(res.statusCode).toBe(200);
    const fresh = /https:\/\/peuks\.test\/b\/([A-Za-z0-9_-]+)/.exec(res.body)![1]!;
    const renewed = String(res.headers['set-cookie']).split(';')[0]!;
    expect((await get('/ecran/reglages', renewed)).statusCode).toBe(200);
    expect((await get('/ecran/reglages', other)).statusCode).toBe(401);
    expect((await get(`/b/${old.token}`)).statusCode).toBe(404);
    expect((await get(`/b/${fresh}`)).statusCode).toBe(303);
  });

  it('chaque ouverture repart pour 30 jours', async () => {
    const cookie = await asBarber(salonYanis, karim.id);
    now = new Date(now.getTime() + 20 * 24 * 3600_000);
    const res = await get(`/ecran/barber/${karim.id}`, cookie);
    expect(String(res.headers['set-cookie'])).toContain(`Max-Age=${SESSION_DAYS * 24 * 3600}`);
    const renewed = String(res.headers['set-cookie']).split(';')[0]!;
    now = new Date(now.getTime() + 20 * 24 * 3600_000);
    expect((await get(`/ecran/barber/${karim.id}`, renewed)).statusCode).toBe(200);
    expect((await get(`/ecran/barber/${karim.id}`, cookie)).statusCode).toBe(401);
  });

  it('pas connecté : on colle son lien (adresse entière ou code), sans réinstaller', async () => {
    const { token } = await createAccessLink(db, { role: 'barber', salonId: salonYanis, barberId: karim.id });
    const login401 = await get('/ecran');
    expect(login401.statusCode).toBe(401);
    expect(login401.body).toContain('Colle ton lien');
    for (const lien of [`https://peuks.test/b/${token}`, `  Ton lien Peuks, garde-le pour toi : https://peuks.test/b/${token} `, token]) {
      const res = await post('/ecran/connexion', { lien });
      expect(res.headers.location).toBe('/ecran');
      expect(String(res.headers['set-cookie'])).toContain('HttpOnly');
    }
    expect((await post('/ecran/connexion', { lien: 'n’importe quoi' })).statusCode).toBe(404);
  });

  it('manifest et icône : « Peuks », plein écran, sans secret ; l’aide seulement une fois connecté', async () => {
    const manifest = await get('/manifest.webmanifest');
    expect(manifest.json()).toMatchObject({ name: 'Peuks', short_name: 'Peuks', display: 'standalone', start_url: '/ecran' });
    for (const icon of ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png']) {
      const res = await get(`/icones/${icon}`);
      expect(res.headers['content-type']).toBe('image/png');
      expect(res.rawPayload.subarray(1, 4).toString()).toBe('PNG');
    }
    const loggedOut = (await get('/ecran')).body;
    expect(loggedOut).toContain('rel="manifest"');
    expect(loggedOut).not.toContain('id="installer"');
    const page = (await get(`/ecran/barber/${karim.id}`, await asBarber(salonYanis, karim.id))).body;
    expect(page).toContain('id="installer"');
    expect(page).toContain('rel="apple-touch-icon"');
    // La page publique des clients n'est pas l'app des barbers.
    const [a] = [await addAppt(karim, 18)];
    expect((await get(`/r/${a.publicToken}`)).body).not.toContain('rel="manifest"');
  });
});

// ---------------------------------------------------------------------------

describe('salon de test : Yanis gérant, Karim salarié', () => {
  it('montre ce qui change sans rien écrire, puis applique', async () => {
    const test = await addSalon('Salon de test');
    const k = await addBarber(test, 'Karim2');
    await db.update(barbers).set({ firstName: 'Karim' }).where(eq(barbers.id, k.id));
    const [demo] = await db.insert(barbers).values({ salonId: test, firstName: 'Yanis', status: 'salarie', active: false }).returning();

    const before = await snapshot();
    const plan = await planTestSalon(db, { now });
    expect(await snapshot()).toBe(before);
    expect(plan.changes).toEqual([
      'Yanis : fiche de démo réactivée (il coupe).',
      'Salon : le gérant est relié à la fiche de Yanis.',
      'Salon : prénom du gérant (vide) → Yanis.',
      'Yanis : 1 prestation(s) copiée(s) de Karim.',
      'Yanis : horaires copiés de Karim (5 plage(s)).',
    ]);

    await plan.apply();
    const [salon] = await db.select().from(salons).where(eq(salons.id, test));
    expect(salon).toMatchObject({ managerBarberId: demo!.id, managerFirstName: 'Yanis' });
    expect(await barberRow(demo!.id)).toMatchObject({ active: true, status: 'salarie' });
    expect((await planTestSalon(db, { now })).changes).toEqual([]);
  });
});
