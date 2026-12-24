/**
 * Écran barber de bout en bout : vraie app Fastify + Postgres en mémoire, connexion par lien.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.js';
import { parisDateTime } from '../src/agenda/time.js';
import type { Db } from '../src/db/client.js';
import { appointments, barbers, clients, jobs, salons, services, workingHours } from '../src/db/schema.js';
import { createAccessLink } from '../src/web/access.js';
import { CSS } from '../src/web/theme.js';
import { createSender } from '../src/whatsapp/sender.js';
import { createTestDb, fakeGraphApi, seedBarber } from './helpers.js';

const SECRET = 'une-cle-de-session-de-test-assez-longue-pour-passer';
const DAY = '2026-12-19';
const NOW = parisDateTime(DAY, 14 * 60 + 5);

let db: Db;
let app: App;
let salonId: string;
let karim: { id: string; numberId: string };
let yanis: string; // loueur

beforeEach(async () => {
  ({ db } = await createTestDb());
  const k = await seedBarber(db, { phoneNumberId: 'k', firstName: 'Karim' });
  salonId = k.salon.id;
  karim = { id: k.barber.id, numberId: k.number.id };
  const [y] = await db.insert(barbers).values({ salonId, firstName: 'Yanis', status: 'loueur' }).returning();
  yanis = y!.id;
  app = buildApp({
    db,
    sender: createSender(db, fakeGraphApi().api),
    metaAppSecret: 'x',
    whatsappVerifyToken: 'y',
    logLevel: 'silent',
    now: () => NOW,
    sessionSecret: SECRET,
    publicBaseUrl: 'https://fade.test',
  });
});

afterEach(async () => {
  await app.close();
});

/** Ouvre un lien et renvoie le cookie de session. */
async function login(token: string): Promise<string> {
  const res = await app.inject({ method: 'GET', url: `/b/${token}` });
  expect(res.statusCode).toBe(303);
  const set = String(res.headers['set-cookie']);
  expect(set).toContain('HttpOnly');
  expect(set).toContain('SameSite=Lax');
  return set.split(';')[0]!;
}

const asGerant = async () => login((await createAccessLink(db, { role: 'gerant', salonId })).token);
const asBarber = async (barberId: string) => login((await createAccessLink(db, { role: 'barber', salonId, barberId })).token);

const get = (url: string, cookie?: string) => app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
const post = (url: string, form: Record<string, string>, cookie?: string, extra: Record<string, string> = {}) =>
  app.inject({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}), ...extra },
    payload: new URLSearchParams(form).toString(),
  });

/** Messages pré-remplis des liens wa.me de la page, décodés. */
const waTexts = (page: string) => [...page.matchAll(/wa\.me\/\d+\?text=([^"]+)/g)].map((m) => decodeURIComponent(m[1]!).replace(/&#39;/g, "'"));

async function addAppt(barberId: string, h: number, m: number, firstName = 'Sami', waId = '33600000001') {
  const [c] = await db.insert(clients).values({ whatsappNumberId: karim.numberId, waId, firstName }).returning();
  const [a] = await db
    .insert(appointments)
    .values({ barberId, clientId: c!.id, startsAt: parisDateTime(DAY, h * 60 + m), endsAt: parisDateTime(DAY, h * 60 + m + 30), status: 'confirme' })
    .returning();
  return a!;
}

describe('connexion', () => {
  it('sans session : page de connexion ; lien inconnu : 404 ; écran sans SESSION_SECRET : 503', async () => {
    expect((await get('/ecran')).statusCode).toBe(401);
    expect((await get('/b/inconnu-inconnu-inconnu-inconnu')).statusCode).toBe(404);
    const off = buildApp({ db, sender: createSender(db, fakeGraphApi().api), metaAppSecret: 'x', whatsappVerifyToken: 'y', logLevel: 'silent' });
    expect((await off.inject({ method: 'GET', url: '/ecran' })).statusCode).toBe(503);
    await off.close();
  });

  it('un barber arrive sur SON planning ; un cookie trafiqué est refusé', async () => {
    const cookie = await asBarber(karim.id);
    const res = await get('/ecran', cookie);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(`/ecran/barber/${karim.id}/retard`);
    expect((await get(`/ecran/barber/${karim.id}`, cookie)).statusCode).toBe(200);
    expect((await get(`/ecran/barber/${karim.id}`, cookie.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')))).statusCode).toBe(401);
  });

  it('couper un lien ferme aussitôt la session ouverte avec lui', async () => {
    const gerant = await asGerant();
    const cookie = await asBarber(karim.id);
    expect((await post('/ecran/salon/liens', { barber: karim.id, action: 'couper' }, gerant)).statusCode).toBe(303);
    expect((await get(`/ecran/barber/${karim.id}`, cookie)).statusCode).toBe(401);
  });

  it('nouveau lien : l’ancien ne marche plus, le nouveau oui (affiché une seule fois)', async () => {
    const gerant = await asGerant();
    const old = await createAccessLink(db, { role: 'barber', salonId, barberId: karim.id });
    const res = await post('/ecran/salon/liens', { barber: karim.id, action: 'nouveau' }, gerant);
    const url = /https:\/\/fade\.test\/b\/([A-Za-z0-9_-]+)/.exec(res.body)![1]!;
    expect((await get(`/b/${old.token}`)).statusCode).toBe(404);
    expect((await get(`/b/${url}`)).statusCode).toBe(303);
  });

  it('formulaire envoyé depuis un autre site : refusé', async () => {
    const cookie = await asBarber(karim.id);
    const res = await post(`/ecran/barber/${karim.id}/retard`, { kind: 'plus_10' }, cookie, { origin: 'https://pirate.example', host: 'fade.test' });
    expect(res.statusCode).toBe(403);
  });
});

describe('bilan du dimanche : réglages', () => {
  it('le gérant enregistre son numéro et l’heure ; un barber ne peut pas', async () => {
    const form = { gerant: '06 12 34 56 78', heure: '21:15' };
    expect((await post('/ecran/salon/bilan', form, await asBarber(karim.id))).statusCode).toBe(403);
    const gerant = await asGerant();
    expect((await post('/ecran/salon/bilan', form, gerant)).headers.location).toBe('/ecran/bilan?ok=bilan');
    const [s] = await db.select().from(salons).where(eq(salons.id, salonId));
    expect(s).toMatchObject({ managerPhone: '33612345678', summaryTime: '21:15:00' });
    const bilanPage = await get('/ecran/bilan', gerant);
    expect(bilanPage.body).toContain('Bilan du dimanche');
    expect(bilanPage.body).toContain('value="21:15"');
  });

  it('heure avant 20h : refusée', async () => {
    expect((await post('/ecran/salon/bilan', { heure: '18:00' }, await asGerant())).statusCode).toBe(400);
  });
});

describe('mode loueur : le gérant ne voit que l’occupation', () => {
  it('planning, réglages, actions et liens d’un loueur : refusés au gérant', async () => {
    const gerant = await asGerant();
    expect((await get(`/ecran/barber/${yanis}`, gerant)).statusCode).toBe(403);
    expect((await get(`/ecran/barber/${yanis}/reglages`, gerant)).statusCode).toBe(403);
    expect((await post(`/ecran/barber/${yanis}/horaires`, { j1: '10h-19h' }, gerant)).statusCode).toBe(403);
    expect((await post(`/ecran/barber/${yanis}/retard`, { kind: 'plus_10' }, gerant)).statusCode).toBe(403);
    expect((await post('/ecran/salon/liens', { barber: yanis, action: 'nouveau' }, gerant)).statusCode).toBe(403);
    const equipe = await get('/ecran/equipe', gerant);
    expect(equipe.body).toContain('Fauteuils loués');
    expect(equipe.body).not.toContain(yanis);
  });

  it('le loueur règle ses horaires et sa fiche ; le bot montre SA fiche à ses clients', async () => {
    const cookie = await asBarber(yanis);
    expect((await post(`/ecran/barber/${yanis}/horaires`, { j6: '10h-13h, 14h-19h' }, cookie)).statusCode).toBe(303);
    expect(await db.select().from(workingHours).where(eq(workingHours.barberId, yanis))).toHaveLength(2);
    expect((await post(`/ecran/barber/${yanis}/fiche`, { paiement: 'Espèces seulement' }, cookie)).statusCode).toBe(303);
    expect((await db.select().from(barbers).where(eq(barbers.id, yanis)))[0]!.paymentMethods).toBe('Espèces seulement');
  });

  it('un salarié ne modifie pas ses horaires ni ses prestations (réglés par le gérant)', async () => {
    const cookie = await asBarber(karim.id);
    expect((await post(`/ecran/barber/${karim.id}/horaires`, { j6: '10h-19h' }, cookie)).statusCode).toBe(403);
    expect((await post(`/ecran/barber/${karim.id}/prestations`, { nom: 'Coupe', duree: '30', prix: '20' }, cookie)).statusCode).toBe(403);
    const gerant = await asGerant();
    expect((await post(`/ecran/barber/${karim.id}/prestations`, { nom: 'Coupe', duree: '30', prix: '20', actif: 'on' }, gerant)).statusCode).toBe(303);
    expect(await db.select().from(services).where(eq(services.barberId, karim.id))).toHaveLength(1);
  });
});

describe('planning du jour', () => {
  it('retard : Peuks annonce qu’il va prévenir ; si l’envoi n’a pas marché, lien WhatsApp pré-rempli', async () => {
    await addAppt(karim.id, 14, 0, 'Ali', '33600000001');
    await addAppt(karim.id, 14, 30, 'Sami', '33600000002');
    const cookie = await asBarber(karim.id);
    await post(`/ecran/barber/${karim.id}/retard`, { kind: 'plus_20' }, cookie);
    // Pendant le délai de regroupement : pas de lien, sinon le client recevrait deux messages.
    const pending = (await get(`/ecran/barber/${karim.id}`, cookie)).body;
    expect(pending).toContain('Peuks prévient tes clients');
    expect(pending).not.toContain('https://wa.me/33600000002');
    // Une tentative a raté : la main revient au barber.
    await db.update(jobs).set({ attempts: 1 }).where(eq(jobs.type, 'alerte_retard'));
    const page = (await get(`/ecran/barber/${karim.id}`, cookie)).body;
    expect(page).toContain('20 min');
    expect(page).toContain('https://wa.me/33600000002?text=');
    expect(waTexts(page).join()).toContain('ton RDV de 14h30 passe à 14h50');
    // Ali est déjà installé (14h) : pas à prévenir.
    expect(page).not.toContain('https://wa.me/33600000001');
  });

  it('imprévu : confirmation d’abord, puis RDV annulé ; si l’envoi a raté, lien WhatsApp + « Prévenu »', async () => {
    const a = await addAppt(karim.id, 16, 0);
    const cookie = await asBarber(karim.id);
    const form = { jour: DAY, debut: '15:00', fin: '19:00' };
    const status = async () => (await db.select().from(appointments).where(eq(appointments.id, a.id)))[0]!;

    // 1er clic : la liste des clients concernés, et rien n'a encore bougé.
    const ask = await post(`/ecran/barber/${karim.id}/imprevu`, form, cookie);
    expect(ask.statusCode).toBe(200);
    expect(ask.body).toContain('1 RDV va être annulé');
    expect(ask.body).toContain('Sami');
    expect((await status()).status).toBe('confirme');

    expect((await post(`/ecran/barber/${karim.id}/imprevu`, { ...form, confirme: '1' }, cookie)).statusCode).toBe(303);
    expect(await status()).toMatchObject({ status: 'annule', cancelledBy: 'barber', imprevuNotifiedAt: null });
    const sending = (await get(`/ecran/barber/${karim.id}?jour=${DAY}`, cookie)).body;
    expect(sending).toContain('Peuks est en train de le prévenir');
    expect(waTexts(sending)).toEqual([]);

    await db.update(jobs).set({ status: 'echec', attempts: 5 }).where(eq(jobs.type, 'imprevu_envoi'));
    const page = (await get(`/ecran/barber/${karim.id}?jour=${DAY}`, cookie)).body;
    expect(waTexts(page).join()).toContain("Salut Sami, imprévu aujourd'hui : ton RDV de 16h est annulé");
    await post(`/ecran/barber/${karim.id}/imprevu/prevenu`, { jour: DAY, rdv: a.id }, cookie);
    expect((await status()).imprevuNotifiedAt).not.toBeNull();
  });

  it('imprévu sur une plage sans RDV : fermée directement, sans écran de confirmation', async () => {
    const cookie = await asBarber(karim.id);
    const res = await post(`/ecran/barber/${karim.id}/imprevu`, { jour: DAY, debut: '15:00', fin: '19:00' }, cookie);
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toContain('ok=imprevu_vide');
  });

  describe('imprévu en mode loueur', () => {
    const form = { jour: DAY, debut: '15:00', fin: '19:00', confirme: '1' };
    const statusOf = async (id: string) => (await db.select().from(appointments).where(eq(appointments.id, id)))[0]!.status;

    it('le gérant ne peut jamais le déclencher : 403, aucun RDV annulé, aucune tâche', async () => {
      const a = await addAppt(yanis, 16, 0);
      const gerant = await asGerant();
      expect((await post(`/ecran/barber/${yanis}/imprevu`, form, gerant)).statusCode).toBe(403);
      expect((await post(`/ecran/barber/${yanis}/imprevu`, { ...form, confirme: '' }, gerant)).statusCode).toBe(403);
      expect((await post(`/ecran/barber/${yanis}/imprevu`, { jour: DAY, journee: 'on', confirme: '1' }, gerant)).statusCode).toBe(403);
      expect((await post(`/ecran/barber/${yanis}/imprevu/prevenu`, { jour: DAY, rdv: a.id }, gerant)).statusCode).toBe(403);
      expect(await statusOf(a.id)).toBe('confirme');
      expect(await db.select().from(jobs).where(eq(jobs.type, 'imprevu_envoi'))).toEqual([]);
    });

    it('un collègue salarié non plus', async () => {
      const a = await addAppt(yanis, 16, 0);
      expect((await post(`/ecran/barber/${yanis}/imprevu`, form, await asBarber(karim.id))).statusCode).toBe(403);
      expect(await statusOf(a.id)).toBe('confirme');
    });

    it('le loueur lui-même : oui', async () => {
      const a = await addAppt(yanis, 16, 0);
      expect((await post(`/ecran/barber/${yanis}/imprevu`, form, await asBarber(yanis))).statusCode).toBe(303);
      expect(await statusOf(a.id)).toBe('annule');
    });

    it('le gérant peut le déclencher pour un salarié', async () => {
      const a = await addAppt(karim.id, 16, 0);
      expect((await post(`/ecran/barber/${karim.id}/imprevu`, form, await asGerant())).statusCode).toBe(303);
      expect(await statusOf(a.id)).toBe('annule');
    });
  });

  it('bloquer une plage déjà prise : refusé avec un message clair', async () => {
    await addAppt(karim.id, 16, 0);
    const cookie = await asBarber(karim.id);
    const res = await post(`/ecran/barber/${karim.id}/bloquer`, { jour: DAY, debut: '15:30', fin: '16:30' }, cookie);
    expect(res.statusCode).toBe(409);
    expect(res.body).toContain('Utilise « Imprévu »');
  });

  it('un prénom de client piégé est affiché comme du texte, jamais exécuté', async () => {
    await addAppt(karim.id, 16, 0, '<script>alert(1)</script>');
    const cookie = await asBarber(karim.id);
    const page = (await get(`/ecran/barber/${karim.id}`, cookie)).body;
    expect(page).not.toContain('<script>alert(1)</script>');
    expect(page).toContain('&lt;script&gt;');
  });

  it('venu : le compteur du client augmente (sert au PS avis Google)', async () => {
    const a = await addAppt(karim.id, 14, 0);
    const cookie = await asBarber(karim.id);
    await post(`/ecran/barber/${karim.id}/presence`, { jour: DAY, rdv: a.id, resultat: 'honore' }, cookie);
    expect((await db.select().from(clients))[0]!.honoredCount).toBe(1);
  });
});

describe('vue semaine', () => {
  it('affiche les RDV de la semaine (lundi → dimanche), pas ceux d’à côté', async () => {
    await addAppt(karim.id, 16, 0, 'Nadir');
    const cookie = await asBarber(karim.id);
    // DAY est un samedi : sa semaine commence le lundi 14.
    const week = (await get(`/ecran/barber/${karim.id}?jour=2026-12-14`, cookie)).body;
    expect(week).toContain('Semaine du 14/12');
    expect(week).toContain('Nadir');
    expect((await get(`/ecran/barber/${karim.id}?jour=2026-12-21`, cookie)).body).not.toContain('Nadir');
  });
});

describe('fiche du salon', () => {
  it('le gérant la modifie, un barber non', async () => {
    const cookie = await asBarber(karim.id);
    expect((await post('/ecran/salon/fiche', { adresse: 'x' }, cookie)).statusCode).toBe(403);
    const gerant = await asGerant();
    expect((await post('/ecran/salon/fiche', { adresse: '12 rue Oberkampf', ps_avis: 'on' }, gerant)).statusCode).toBe(303);
    expect((await db.select().from(salons))[0]!.address).toBe('12 rue Oberkampf');
  });
});

describe('report vers un collègue', () => {
  const flags = async (id: string) => (await db.select().from(barbers).where(eq(barbers.id, id)))[0]!;
  const salonFlag = async () => (await db.select().from(salons).where(eq(salons.id, salonId)))[0]!.colleagueReferralEnabled;

  it('coupé par défaut ; le gérant l’active pour ses salariés, ce qui ne touche pas le loueur', async () => {
    expect(await salonFlag()).toBe(false);
    const gerant = await asGerant();
    expect((await get('/ecran/equipe', gerant)).body).toContain('Activer le report entre barbers');
    expect((await post('/ecran/salon/report', { report: 'on' }, gerant)).statusCode).toBe(303);
    expect(await salonFlag()).toBe(true);
    expect(await flags(yanis)).toMatchObject({ colleagueReferralEnabled: false, colleagueReceiveEnabled: false });
  });

  it('le gérant ne peut JAMAIS l’activer pour un loueur', async () => {
    const gerant = await asGerant();
    const res = await post(`/ecran/barber/${yanis}/report`, { envoyer: 'on', recevoir: 'on' }, gerant);
    expect(res.statusCode).toBe(403);
    expect(await flags(yanis)).toMatchObject({ colleagueReferralEnabled: false, colleagueReceiveEnabled: false });
  });

  it('le loueur règle « envoyer » et « recevoir » séparément ; un salarié n’a pas ces réglages', async () => {
    const loueur = await asBarber(yanis);
    expect((await get('/ecran/reglages', loueur)).body).toContain('Recevoir les clients');
    expect((await post(`/ecran/barber/${yanis}/report`, { recevoir: 'on' }, loueur)).statusCode).toBe(303);
    expect(await flags(yanis)).toMatchObject({ colleagueReferralEnabled: false, colleagueReceiveEnabled: true });

    const salarie = await asBarber(karim.id);
    expect((await post(`/ecran/barber/${karim.id}/report`, { envoyer: 'on' }, salarie)).statusCode).toBe(403);
    expect((await post('/ecran/salon/report', { report: 'on' }, salarie)).statusCode).toBe(403);
  });
});

describe('prestations', () => {
  it('couper la dernière prestation active : refusé avec un message clair', async () => {
    const [s] = await db.insert(services).values({ barberId: yanis, name: 'Coupe', durationMinutes: 30, priceCents: 2000 }).returning();
    const res = await post(`/ecran/barber/${yanis}/prestations`, { id: s!.id, nom: 'Coupe', duree: '30', prix: '20' }, await asBarber(yanis));
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('Garde au moins une prestation active');
    const [after] = await db.select().from(services).where(eq(services.id, s!.id));
    expect(after!.active).toBe(true);
  });
});

describe('RDV ajouté à la main', () => {
  const coupe = async (barberId: string) =>
    (await db.insert(services).values({ barberId, name: 'Coupe', durationMinutes: 30, priceCents: 2000 }).returning())[0]!.id;
  const form = (prestation: string, extra: Record<string, string> = {}) => ({ prenom: 'Momo', prestation, jour: DAY, heure: '16:00', telephone: '', ...extra });
  const rows = (barberId: string) => db.select().from(appointments).where(eq(appointments.barberId, barberId));

  it('bouton et créneaux libres mènent au formulaire ; le RDV ajouté s’affiche « pas de rappel »', async () => {
    await db.insert(workingHours).values({ barberId: karim.id, weekday: 6, startTime: '10:00', endTime: '19:00' });
    const service = await coupe(karim.id);
    const cookie = await asBarber(karim.id);
    const before = (await get('/ecran', cookie)).body;
    expect(before).toContain('+ Ajouter un RDV');
    expect(before).toContain(`/ecran/barber/${karim.id}/ajouter?jour=${DAY}&amp;heure=10:00`);
    expect(before).toContain(`data-add="/ecran/barber/${karim.id}/ajouter?jour=${DAY}"`);
    const page = (await get(`/ecran/barber/${karim.id}/ajouter?jour=${DAY}&heure=16:00`, cookie)).body;
    expect(page).toContain('value="16:00"');
    expect(page).toContain('Préviens ton client');
    const res = await post(`/ecran/barber/${karim.id}/ajouter`, form(service, { telephone: '06 12 34 56 78' }), cookie);
    expect(res.statusCode).toBe(303);
    expect((await rows(karim.id))[0]).toMatchObject({ source: 'barber', manualFirstName: 'Momo', manualPhone: '33612345678' });
    const after = (await get('/ecran', cookie)).body;
    expect(after).toContain('pas de rappel');
    expect(after).toContain('Déplacer ou annuler');

    const taken = await post(`/ecran/barber/${karim.id}/ajouter`, form(service, { prenom: 'Ilies' }), cookie);
    expect(taken.statusCode).toBe(409);
    expect(taken.body).toContain('Il y a déjà un RDV sur ce créneau.');
    expect(taken.body).toContain('value="Ilies"');
  });

  it('déplacer puis annuler : « À prévenir toi-même », lien WhatsApp, « J’ai prévenu »', async () => {
    const service = await coupe(karim.id);
    const cookie = await asGerant();
    await post(`/ecran/barber/${karim.id}/ajouter`, form(service, { telephone: '0612345678' }), cookie);
    const [a] = await rows(karim.id);
    const url = `/ecran/barber/${karim.id}/rdv/${a!.id}`;
    expect((await get(url, cookie)).body).toContain('Peuks ne peut pas lui écrire');
    expect((await post(`${url}/deplacer`, { jour: DAY, heure: '17:00' }, cookie)).statusCode).toBe(303);
    let page = (await get('/ecran/barber/' + karim.id, cookie)).body;
    expect(page).toContain('À prévenir toi-même');
    expect(waTexts(page)[0]).toContain('j\'ai déplacé ton RDV du samedi 19 déc. à 16h au samedi 19 déc. à 17h');
    expect((await post(`${url}/annuler`, {}, cookie)).statusCode).toBe(303);
    page = (await get('/ecran/barber/' + karim.id, cookie)).body;
    expect(waTexts(page)[0]).toContain('ton RDV de samedi 19 déc. à 16h est annulé');
    expect((await post(`${url}/prevenu`, { jour: DAY }, cookie)).statusCode).toBe(303);
    expect((await get('/ecran/barber/' + karim.id, cookie)).body).not.toContain('À prévenir toi-même');
  });

  it('le gérant ne peut rien ajouter, déplacer ni annuler chez un loueur ; le loueur, si', async () => {
    const service = await coupe(yanis);
    const gerant = await asGerant();
    const owner = await asBarber(yanis);
    const base = `/ecran/barber/${yanis}`;
    expect((await get(`${base}/ajouter`, gerant)).statusCode).toBeGreaterThanOrEqual(400);
    expect((await post(`${base}/ajouter`, form(service), gerant)).statusCode).toBeGreaterThanOrEqual(400);
    expect(await rows(yanis)).toHaveLength(0);
    expect((await post(`${base}/ajouter`, form(service), owner)).statusCode).toBe(303);
    const [a] = await rows(yanis);
    for (const [path, body] of [['', {}], ['/deplacer', { jour: DAY, heure: '17:00' }], ['/annuler', {}], ['/prevenu', {}]] as const) {
      const url = `${base}/rdv/${a!.id}${path}`;
      const res = path === '' ? await get(url, gerant) : await post(url, body, gerant);
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
    }
    expect((await rows(yanis))[0]).toMatchObject({ status: 'confirme', startsAt: parisDateTime(DAY, 16 * 60) });
  });

  it('retard : un client sans WhatsApp est à prévenir par le barber, même pendant l’envoi automatique', async () => {
    const service = await coupe(karim.id);
    const cookie = await asBarber(karim.id);
    await addAppt(karim.id, 14, 30);
    await post(`/ecran/barber/${karim.id}/ajouter`, form(service, { heure: '15:00', telephone: '0612345678' }), cookie);
    await post(`/ecran/barber/${karim.id}/retard`, { kind: 'plus_20' }, cookie);
    const page = (await get('/ecran', cookie)).body;
    expect(page).toContain('Peuks prévient tes clients');
    expect(page).toContain('À prévenir (retard de plus de 10 min)');
    expect(waTexts(page).some((t) => t.includes('Momo') && t.includes('15h20'))).toBe(true);
  });
});

describe('zoom et taille du texte', () => {
  const viewport = (body: string) => /<meta name="viewport" content="([^"]*)">/.exec(body)![1]!;
  const bloqueLeZoom = (body: string) =>
    viewport(body).includes('maximum-scale=1,user-scalable=no') && /<html[^>]* data-nozoom>/.test(body);
  const gardeLeZoom = (body: string) =>
    viewport(body) === 'width=device-width,initial-scale=1,viewport-fit=cover' && !/<html[^>]* data-nozoom>/.test(body);

  it('écrans connectés : pas de zoom', async () => {
    const barber = await asBarber(karim.id);
    const gerant = await asGerant();
    for (const [url, cookie] of [
      [`/ecran/barber/${karim.id}`, barber],
      ['/ecran/reglages', barber],
      ['/ecran/equipe', gerant],
      ['/ecran/salon', gerant],
      ['/ecran/bilan', gerant],
    ] as const) {
      const res = await get(url, cookie);
      expect(res.statusCode, url).toBe(200);
      expect(bloqueLeZoom(res.body), url).toBe(true);
    }
  });

  it('page de retard des clients et pages sans connexion : le zoom reste', async () => {
    const a = await addAppt(karim.id, 16, 0);
    const retard = await get(`/r/${a.publicToken}`);
    expect(retard.statusCode).toBe(200);
    expect(gardeLeZoom(retard.body)).toBe(true);
    for (const url of ['/r/00000000-0000-0000-0000-000000000000', '/ecran', '/b/inconnu-inconnu-inconnu-inconnu']) {
      expect(gardeLeZoom((await get(url)).body), url).toBe(true);
    }
  });

  it('aucun texte sous 13 px, et 16 px dans les champs (sinon l’iPhone zoome à la saisie)', () => {
    const sizes = [...CSS.matchAll(/(?:font-size:|font:\d+ )(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(20);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(13);
    expect(CSS).toContain('input{font-size:16px;');
    // Sans l'espace, le navigateur ignore toute la règle de police.
    expect(CSS).toContain('font:400 16px/1.45 Geist,');
  });
});
