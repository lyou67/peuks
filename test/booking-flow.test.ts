/**
 * Parcours complet de réservation, de bout en bout : vraie app Fastify, vrai Postgres en mémoire,
 * faux Meta. Les clics sont joués EXACTEMENT comme `npm run simulate -- choix …` : on lit les
 * options du dernier message reçu (extractOptions), on choisit (pickOption), on envoie le faux
 * webhook signé correspondant (clickWebhook).
 *
 * Agenda de démo de Karim, installé un lundi 14 décembre 2026 à 9h :
 * mardi → samedi 10h-13h / 14h-19h, jour off jeudi 17, créneau bloqué mercredi 16 de 15h à 16h.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.js';
import type { Db } from '../src/db/client.js';
import { installDemoAgenda } from '../src/db/demo-agenda.js';
import { appointments, barbers, clients, conversations, outboundMessages, salons, services, workingHours } from '../src/db/schema.js';
import { createSender } from '../src/whatsapp/sender.js';
import { signBody } from '../src/whatsapp/signature.js';
import { extractOptions, pickOption } from '../src/whatsapp/simulation.js';
import { buttonWebhook, clickWebhook, createTestDb, fakeGraphApi, seedBarber, textWebhook } from './helpers.js';

const SECRET = 'secret-test';
/** Lundi 14 décembre 2026, 9h à Paris. */
const LUNDI_9H = new Date('2026-12-14T08:00:00Z');
const ADRESSE = '12 rue Oberkampf, 75011 Paris';

type Payload = Record<string, unknown>;

let db: Db;
let app: App;
let meta: ReturnType<typeof fakeGraphApi>;
let karim: Awaited<ReturnType<typeof seedBarber>>;
let now: Date;
let maxMessages: number;
let seq = 0;

function makeApp(): App {
  return buildApp({
    db,
    sender: createSender(db, meta.api),
    metaAppSecret: SECRET,
    whatsappVerifyToken: 'v',
    logLevel: 'silent',
    now: () => now,
    maxBotMessagesPerBooking: maxMessages,
  });
}

beforeEach(async () => {
  ({ db } = await createTestDb());
  karim = await seedBarber(db, { firstName: 'Karim' });
  await installDemoAgenda(db, { barberId: karim.barber.id, salonId: karim.salon.id, today: '2026-12-14', address: ADRESSE });
  meta = fakeGraphApi();
  now = LUNDI_9H;
  maxMessages = 15;
  app = makeApp();
});

afterEach(async () => {
  await app.close();
});

/** Envoie un ou plusieurs webhooks signés EN MÊME TEMPS, puis attend la fin des traitements. */
async function post(...payloads: unknown[]): Promise<void> {
  await Promise.all(
    payloads.map((p) => {
      const body = JSON.stringify(p);
      return app.inject({
        method: 'POST',
        url: '/webhook',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(body, SECRET) },
        payload: body,
      });
    }),
  );
  await app.drainBackground();
}

const bodyOf = (p: Payload): string =>
  p.type === 'text' ? (p.text as { body: string }).body : (p.interactive as { body: { text: string } }).body.text;

/** Un faux client WhatsApp. */
function client(from: string, name = 'Sami') {
  const sent = () => meta.sent.filter((s) => s.payload.to === from).map((s) => s.payload);
  const c = {
    sent,
    last(): Payload {
      const all = sent();
      if (all.length === 0) throw new Error(`${name} n'a reçu aucun message`);
      return all.at(-1)!;
    },
    body: () => bodyOf(c.last()),
    titles: () => extractOptions(c.last()).map((o) => o.title),
    texte: (text: string) => post(textWebhook({ from, name, text, wamid: `wamid.IN.${++seq}` })),
    /** Le faux webhook du clic sur une option d'un message (le dernier par défaut). */
    click(choice: string, message: Payload = c.last()) {
      const options = extractOptions(message);
      const option = pickOption(options, choice);
      if (!option) throw new Error(`Option « ${choice} » absente. Options : ${options.map((o) => o.title).join(' | ')}`);
      return clickWebhook(option, { from, name, wamid: `wamid.IN.${++seq}` });
    },
    choix: (choice: string, message?: Payload) => post(c.click(choice, message)),
  };
  return c;
}

/** Parcours complet jusqu'au « Oui ». */
async function reserver(c: ReturnType<typeof client>, prestation = 'Coupe', jour = 'Mardi 15 déc.', heure = '14h') {
  await c.texte('Salut');
  await c.choix(prestation);
  await c.choix(jour);
  await c.choix(heure);
  await c.choix('Oui');
}

const allAppointments = () => db.select().from(appointments);

describe('1er message', () => {
  it('les prestations sont directement dans une liste, avec la phrase RGPD pour un nouveau client', async () => {
    const sami = client('33600000001');
    await sami.texte('Salut');

    expect(meta.sent).toHaveLength(1);
    const m = sami.last();
    expect((m.interactive as { type: string }).type).toBe('list');
    expect(sami.body()).toBe(
      "Salut ! Ici le WhatsApp de Karim ✂️\nChoisis ta prestation pour réserver 👇\n\nℹ️ On garde ton numéro et ton prénom pour tes RDV, et 60 jours les messages que je ne comprends pas. Pour tout effacer, écris SUPPRIMER.",
    );
    // L'adresse du salon est renseignée : la fiche n'est pas vide, la ligne « Infos » apparaît.
    expect(sami.titles()).toEqual(['Coupe', 'Coupe + barbe', 'Barbe', 'ℹ️ Infos du salon']);
    const rows = (m.interactive as { action: { sections: { rows: { description: string }[] }[] } }).action.sections[0]!.rows;
    expect(rows.map((r) => r.description)).toEqual(['30 min · 20 €', '45 min · 25 €', '20 min · 12 €']);
  });

  it('client qui a déjà un RDV : il le voit, et peut quand même réserver', async () => {
    const sami = client('33600000001');
    await reserver(sami);

    await sami.texte('Salut');
    expect(sami.body()).toBe("Salut ! Ici le WhatsApp de Karim ✂️\n📅 Tu as déjà un RDV mardi 15 déc. à 14h.\nTu veux faire quoi ?");
    expect(sami.titles()).toEqual(['Coupe', 'Coupe + barbe', 'Barbe', 'Modifier mon RDV', 'Annuler mon RDV', 'ℹ️ Infos du salon']);

    await sami.choix('Barbe');
    await sami.choix('Samedi 19 déc.');
    await sami.choix('10h');
    await sami.choix('Oui');
    expect(await allAppointments()).toHaveLength(2);

    await sami.texte('Salut');
    expect(sami.body()).toContain('📅 Tu as déjà 2 RDV à venir (le prochain mardi 15 déc. à 14h).');
  });

  it('trop de prestations pour la liste : menu à boutons puis liste des prestations (2 messages)', async () => {
    await db.insert(services).values(
      Array.from({ length: 8 }, (_, i) => ({
        barberId: karim.barber.id,
        name: `Prestation ${i + 1}`,
        durationMinutes: 30,
        priceCents: 1500,
        sortOrder: 10 + i,
      })),
    );
    const sami = client('33600000001');
    await sami.texte('Salut');
    expect((sami.last().interactive as { type: string }).type).toBe('button');
    expect(sami.titles()).toEqual(['Réserver', 'ℹ️ Infos du salon']);

    await sami.choix('Réserver');
    expect(sami.body()).toBe('Choisis ta prestation 👇');
    expect(sami.titles()).toHaveLength(10);
    expect(sami.titles().at(-1)).toBe('Autres prestations ▸');

    await sami.choix('Autres prestations ▸');
    expect(sami.titles()).toEqual(['Prestation 7', 'Prestation 8']);
    await sami.choix('Prestation 8');
    expect(sami.body()).toBe('Prestation 8 : choisis ton jour 👇');
  });

  it('9 prestations : en liste sans RDV ; avec un RDV, petit menu en liste (4 choix, trop pour 3 boutons)', async () => {
    await db.insert(services).values(
      Array.from({ length: 6 }, (_, i) => ({ barberId: karim.barber.id, name: `Presta ${i + 1}`, durationMinutes: 30, priceCents: 1500, sortOrder: 10 + i })),
    );
    const sami = client('33600000001');
    await sami.texte('Salut');
    expect(sami.titles()).toHaveLength(10); // 9 prestations + « ℹ️ Infos du salon »

    await sami.choix('Coupe');
    await sami.choix('Mardi 15 déc.');
    await sami.choix('14h');
    await sami.choix('Oui');
    await sami.texte('Salut');
    expect((sami.last().interactive as { type: string }).type).toBe('list');
    expect(sami.titles()).toEqual(['Réserver', 'Modifier mon RDV', 'Annuler mon RDV', 'ℹ️ Infos du salon']);
    expect(sami.body()).toContain('Tu as déjà un RDV mardi 15 déc. à 14h.');

    // Sans fiche : retour aux 3 boutons [Réserver] [Modifier] [Annuler].
    await db.update(salons).set({ address: null }).where(eq(salons.id, karim.salon.id));
    await sami.texte('Salut');
    expect((sami.last().interactive as { type: string }).type).toBe('button');
    expect(sami.titles()).toEqual(['Réserver', 'Modifier', 'Annuler']);
  });
});

describe('réserver', () => {
  it('parcours complet en 5 messages ; le RDV n’existe qu’au « Oui »', async () => {
    const sami = client('33600000001');
    await sami.texte('Salut');
    await sami.choix('Coupe');

    expect(sami.body()).toBe('Coupe : choisis ton jour 👇');
    // Jeudi 17 = jour off : absent. Dimanche et lundi : pas travaillés.
    expect(sami.titles()).toEqual([
      'Mardi 15 déc.', 'Mercredi 16 déc.', 'Vendredi 18 déc.', 'Samedi 19 déc.',
      'Mardi 22 déc.', 'Mercredi 23 déc.', 'Jeudi 24 déc.', 'Autre prestation',
    ]);
    const jours = (sami.last().interactive as { action: { sections: { rows: { description?: string }[] }[] } }).action.sections[0]!.rows;
    expect(jours[0]!.description).toBe('Demain · 26 créneaux dès 10h');
    expect(jours[1]!.description).toBe('20 créneaux dès 10h'); // mercredi : 15h-16h bloqué

    await sami.choix('Mardi 15 déc.');
    expect(sami.body()).toBe('Mardi 15 déc. · Coupe\nChoisis ton heure 👇');
    expect(sami.titles()).toEqual(['10h', '11h', '12h30', '14h', '15h', '16h', '17h', '18h', 'Toutes les heures', 'Autre jour']);

    await sami.choix('14h');
    expect(sami.body()).toBe("Mardi 15 déc. à 14h, coupe, c'est bon ?");
    expect(sami.titles()).toEqual(['Oui', 'Changer']);
    expect(await allAppointments()).toHaveLength(0); // récap obligatoire : rien en base

    await sami.choix('Oui');
    const [rdv] = await allAppointments();
    expect(rdv).toMatchObject({ status: 'confirme', source: 'bot', priceCents: 2000, barberId: karim.barber.id });
    expect(rdv!.startsAt.toISOString()).toBe('2026-12-15T13:00:00.000Z');
    expect(rdv!.endsAt.toISOString()).toBe('2026-12-15T13:30:00.000Z');

    expect(sami.body()).toBe(
      [
        "C'est calé avec Karim ✅",
        '📅 Mardi 15 décembre à 14h',
        '✂️ Coupe · 20 €',
        `📍 Salon Test, ${ADRESSE}`,
        '',
        'Pour modifier ou annuler, écris-moi ici.',
      ].join('\n'),
    );
    expect(meta.sent).toHaveLength(5);

    // Les 5 messages sont rattachés au RDV (coût Meta par RDV, étape 6).
    const out = await db.select().from(outboundMessages);
    expect(out).toHaveLength(5);
    expect(out.every((o) => o.appointmentId === rdv!.id)).toBe(true);

    const [conv] = await db.select().from(conversations);
    expect(conv).toMatchObject({ step: 'aucune', botMessages: 0, pendingToken: null });
  });

  it('« Changer » ramène aux jours ; « Toutes les heures », « Plus tard ▸ », « ◂ Plus tôt » et « Autre jour » naviguent', async () => {
    // On feuillette tout : au-delà du plafond de messages d'un vrai client, qui n'est pas testé ici.
    maxMessages = 30;
    await app.close();
    app = makeApp();
    const sami = client('33600000001');
    await sami.texte('Salut');
    await sami.choix('Coupe');
    await sami.choix('Mardi 15 déc.');
    await sami.choix('Toutes les heures');
    // 10h15 et 12h15 manquent : ils laisseraient 15 min, trop court pour toute prestation.
    const page1 = ['10h', '10h30', '10h45', '11h', '11h15', '11h30', '11h45', '12h', 'Plus tard ▸', 'Autre jour'];
    expect(sami.titles()).toEqual(page1);
    await sami.choix('Plus tard ▸');
    expect(sami.titles()).toEqual(['◂ Plus tôt', '12h30', '14h', '14h30', '14h45', '15h', '15h15', '15h30', 'Plus tard ▸', 'Autre jour']);
    const rows = (sami.last().interactive as { action: { sections: { rows: { description?: string }[] }[] } }).action.sections[0]!.rows;
    expect(rows[0]!.description).toBe('Avant 12h30');
    expect(rows[8]!.description).toBe('Après 15h30');

    await sami.choix('Plus tard ▸');
    await sami.choix('Plus tard ▸');
    expect(sami.titles()).toEqual(['◂ Plus tôt', '17h30', '17h45', '18h', '18h30', 'Autre jour']);
    await sami.choix('◂ Plus tôt');
    expect(sami.titles()[1]).toBe('15h45');
    await sami.choix('◂ Plus tôt');
    await sami.choix('◂ Plus tôt');
    expect(sami.titles()).toEqual(page1);

    await sami.choix('Autre jour');
    expect(sami.body()).toBe('Coupe : choisis ton jour 👇');
    await sami.choix('Samedi 19 déc.');
    await sami.choix('11h');
    await sami.choix('Changer');
    expect(sami.body()).toBe('Coupe : choisis ton jour 👇');
    expect(await allAppointments()).toHaveLength(0);

    await sami.choix('Autre prestation');
    expect(sami.body()).toBe('Choisis ta prestation 👇');
    await sami.choix('Coupe + barbe');
    expect(sami.body()).toBe('Coupe + barbe : choisis ton jour 👇');
  });

  it('vendredi 10h-12h30 / 14h-19h : rien pendant la pause, la coupe + barbe (45 min) jamais à 12h', async () => {
    await db.delete(workingHours).where(and(eq(workingHours.barberId, karim.barber.id), eq(workingHours.weekday, 5)));
    await db.insert(workingHours).values([
      { barberId: karim.barber.id, weekday: 5, startTime: '10:00', endTime: '12:30' },
      { barberId: karim.barber.id, weekday: 5, startTime: '14:00', endTime: '19:00' },
    ]);
    const sami = client('33600000001');
    await sami.texte('Salut');
    await sami.choix('Coupe + barbe');
    await sami.choix('Vendredi 18 déc.');
    // 11h45 finit pile au début de la pause ; 12h (45 min) déborderait.
    const coupeBarbe = sami.titles();
    expect(coupeBarbe).toEqual(expect.arrayContaining(['10h', '11h45', '14h']));
    expect(coupeBarbe.filter((h) => /^(12h|13h)/.test(h))).toEqual([]);

    await sami.choix('Autre jour');
    await sami.choix('Autre prestation');
    await sami.choix('Coupe');
    await sami.choix('Vendredi 18 déc.');
    expect(sami.titles()).toContain('12h'); // 30 min à 12h : tient
    expect(sami.titles().filter((h) => /^(12h30|13h)/.test(h))).toEqual([]);
  });

  it('le créneau bloqué (mercredi 15h-16h) n’est pas proposé ; ceux qui le touchent sont dans la première liste', async () => {
    const sami = client('33600000001');
    await sami.texte('Salut');
    await sami.choix('Coupe');
    await sami.choix('Mercredi 16 déc.');
    expect(sami.titles()).toEqual(expect.arrayContaining(['14h30', '16h']));
    expect(sami.titles()).not.toContain('15h');
    expect(sami.titles()).not.toContain('15h30');
  });

  it('délai minimum et écart des créneaux réglables par barber', async () => {
    await db.update(barbers).set({ minBookingNoticeMinutes: 180, slotStepMinutes: 60 }).where(eq(barbers.id, karim.barber.id));
    now = new Date('2026-12-15T09:30:00Z'); // mardi 10h30 → rien avant 13h30
    const sami = client('33600000001');
    await sami.texte('Salut');
    await sami.choix('Coupe');
    const jours = (sami.last().interactive as { action: { sections: { rows: { title: string; description?: string }[] }[] } }).action.sections[0]!.rows;
    expect(jours[0]).toMatchObject({ title: 'Mardi 15 déc.', description: "Aujourd'hui · 5 créneaux dès 14h" });

    await sami.choix('Mardi 15 déc.');
    expect(sami.titles()).toEqual(['14h', '15h', '16h', '17h', '18h', 'Autre jour']);
  });

  it('créneau pris entre le récap et le « Oui » : « vient d’être pris » et on repropose les créneaux', async () => {
    const sami = client('33600000001', 'Sami');
    const yanis = client('33600000002', 'Yanis');
    await sami.texte('Salut');
    await sami.choix('Coupe');
    await sami.choix('Mardi 15 déc.');
    await sami.choix('14h');

    await reserver(yanis, 'Coupe', 'Mardi 15 déc.', '14h');
    await sami.choix('Oui');

    expect(sami.body()).toBe("Aïe, ce créneau vient d'être pris 😕\nMardi 15 déc. · Coupe\nChoisis ton heure 👇");
    expect(sami.titles()).not.toContain('14h');
    expect(await allAppointments()).toHaveLength(1);

    await sami.choix('14h30');
    await sami.choix('Oui');
    expect(await allAppointments()).toHaveLength(2);
  });

  it('DOUBLE RÉSERVATION : deux « Oui » simultanés sur le même créneau → un seul RDV', async () => {
    const sami = client('33600000001', 'Sami');
    const yanis = client('33600000002', 'Yanis');
    for (const c of [sami, yanis]) {
      await c.texte('Salut');
      await c.choix('Coupe');
      await c.choix('Mardi 15 déc.');
      await c.choix('14h');
    }

    await post(sami.click('Oui'), yanis.click('Oui'));

    expect(await allAppointments()).toHaveLength(1);
    const bodies = [sami.body(), yanis.body()];
    expect(bodies.filter((b) => b.startsWith("C'est calé"))).toHaveLength(1);
    expect(bodies.filter((b) => b.startsWith("Aïe, ce créneau vient d'être pris"))).toHaveLength(1);
  });

  it('double clic sur « Oui » : un seul RDV, une seule confirmation', async () => {
    const sami = client('33600000001');
    await sami.texte('Salut');
    await sami.choix('Coupe');
    await sami.choix('Mardi 15 déc.');
    await sami.choix('14h');
    const recap = sami.last();

    await post(sami.click('Oui', recap), sami.click('Oui', recap));
    await sami.choix('Oui', recap); // et encore un, plus tard

    expect(await allAppointments()).toHaveLength(1);
    expect(sami.sent().filter((p) => bodyOf(p).startsWith("C'est calé"))).toHaveLength(1);
    expect(meta.sent).toHaveLength(5);
  });

  it('« Oui » sur un vieux récap : jamais de RDV en trop', async () => {
    const sami = client('33600000001');
    await sami.texte('Salut');
    await sami.choix('Coupe');
    await sami.choix('Mardi 15 déc.');
    await sami.choix('14h');
    const recap14h = sami.last();
    await sami.choix('Changer');
    await sami.choix('Mardi 15 déc.');
    await sami.choix('15h');
    const recap15h = sami.last();

    await sami.choix('Oui', recap14h);
    expect(sami.body()).toBe("Ce message n'est plus à jour 🙂\nMardi 15 déc. à 15h, coupe, c'est bon ?");
    expect(await allAppointments()).toHaveLength(0);

    await sami.choix('Oui', recap15h);
    await sami.choix('Oui', recap14h);
    expect(sami.body()).toBe(
      "Ce message n'est plus à jour 🙂\nSalut ! Ici le WhatsApp de Karim ✂️\n📅 Tu as déjà un RDV mardi 15 déc. à 15h.\nTu veux faire quoi ?",
    );
    const rdvs = await allAppointments();
    expect(rdvs).toHaveLength(1);
    expect(rdvs[0]!.startsAt.toISOString()).toBe('2026-12-15T14:00:00.000Z');
  });
});

describe('texte libre et mémoire du parcours', () => {
  it('texte libre au milieu : on renvoie l’étape en cours UNE fois, puis silence', async () => {
    const sami = client('33600000001');
    await sami.texte('Salut');
    await sami.choix('Coupe');
    const avant = meta.sent.length;

    await sami.texte("t'as rien samedi ?");
    expect(meta.sent.length).toBe(avant + 1);
    expect(sami.body()).toBe("Pour l'instant je marche seulement avec les boutons 🙂\nCoupe : choisis ton jour 👇");
    expect(sami.titles()[0]).toBe('Mardi 15 déc.');

    await sami.texte('allo ?');
    expect(meta.sent.length).toBe(avant + 1); // dans le doute, le bot se tait

    // Les boutons marchent toujours, et la relance revient à l'étape suivante.
    await sami.choix('Samedi 19 déc.');
    await sami.texte('???');
    expect(sami.body()).toBe("Pour l'instant je marche seulement avec les boutons 🙂\nSamedi 19 déc. · Coupe\nChoisis ton heure 👇");
  });

  it('relance refusée par Meta : le client n’a rien reçu, le texte suivant la renvoie (puis silence)', async () => {
    const sami = client('33600000001');
    await sami.texte('Salut');
    const avant = meta.sent.length;

    // La relance part chez Meta, qui la refuse (panne, mauvais token…) : rien n'arrive au client.
    meta.failNextSend();
    await sami.texte('Salut');
    expect(meta.sent.length).toBe(avant);
    const echecs = await db.select().from(outboundMessages).where(eq(outboundMessages.status, 'failed'));
    expect(echecs).toHaveLength(1);

    // Le client réécrit : il n'a jamais vu la relance, on la renvoie au lieu de se taire.
    await sami.texte('Salut ?');
    expect(meta.sent.length).toBe(avant + 1);
    // (La phrase RGPD est partie avec le 1er message : elle ne revient pas.)
    expect(sami.body()).toBe("Pour l'instant je marche seulement avec les boutons 🙂\nSalut ! Ici le WhatsApp de Karim ✂️\nChoisis ta prestation pour réserver 👇");

    // Cette fois la relance est bien arrivée : la règle « une seule relance » reprend.
    await sami.texte('allo ?');
    expect(meta.sent.length).toBe(avant + 1);
  });

  it('REDÉMARRAGE du serveur au milieu du parcours : rien n’est perdu', async () => {
    const sami = client('33600000001');
    await sami.texte('Salut');
    await sami.choix('Coupe');
    await sami.choix('Mardi 15 déc.');
    const creneaux = sami.last();

    await app.close();
    app = makeApp(); // nouveau serveur, même base
    await sami.choix('14h', creneaux);
    expect(sami.body()).toBe("Mardi 15 déc. à 14h, coupe, c'est bon ?");

    await app.close();
    app = makeApp();
    await sami.choix('Oui');
    expect(await allAppointments()).toHaveLength(1);
    expect(sami.body()).toContain("C'est calé avec Karim ✅");
  });
});

describe('plafond de messages par RDV (MAX_BOT_MESSAGES_PER_BOOKING)', () => {
  it('au plafond : « Je te laisse voir directement avec Karim », puis silence ; 24 h après, on repart de zéro', async () => {
    maxMessages = 5;
    await app.close();
    app = makeApp();
    const sami = client('33600000001');
    await sami.texte('Salut'); // 1
    await sami.choix('Coupe'); // 2
    await sami.choix('Mardi 15 déc.'); // 3
    await sami.choix('Autre jour'); // 4
    const jours = sami.last();
    await sami.choix('Mardi 15 déc.'); // 5 = message de plafond
    expect(sami.body()).toBe('Je te laisse voir directement avec Karim 🙂');

    const n = meta.sent.length;
    await sami.choix('Samedi 19 déc.', jours);
    await sami.texte('allo');
    expect(meta.sent.length).toBe(n);

    now = new Date(LUNDI_9H.getTime() + 25 * 3600 * 1000);
    await sami.texte('Salut');
    expect(sami.titles()).toEqual(['Coupe', 'Coupe + barbe', 'Barbe', 'ℹ️ Infos du salon']);
  });

  it('un message refusé par Meta ne compte pas dans le plafond', async () => {
    maxMessages = 3;
    await app.close();
    app = makeApp();
    const sami = client('33600000001');
    await sami.texte('Salut'); // 1
    const accueil = sami.last();
    meta.failNextSend();
    await sami.choix('Coupe', accueil); // refusé par Meta : ne compte pas
    await sami.choix('Coupe', accueil); // 2 (sans la correction, ce serait déjà le message de plafond)
    expect(sami.body()).toBe('Coupe : choisis ton jour 👇');
    await sami.choix('Mardi 15 déc.'); // 3 = message de plafond
    expect(sami.body()).toBe('Je te laisse voir directement avec Karim 🙂');
  });

  it('le plafond ne bloque jamais la confirmation d’un RDV', async () => {
    maxMessages = 5;
    await app.close();
    app = makeApp();
    const sami = client('33600000001');
    await reserver(sami); // 4 messages + confirmation
    expect(await allAppointments()).toHaveLength(1);
    expect(sami.body()).toContain("C'est calé avec Karim ✅");
  });
});

describe('modifier', () => {
  it('un seul RDV : la liste est sautée, et on déplace le MÊME RDV (même sur un créneau qui chevauche l’ancien)', async () => {
    const sami = client('33600000001');
    await reserver(sami, 'Coupe + barbe', 'Mardi 15 déc.', '14h');
    const [avant] = await allAppointments();

    await sami.texte('Salut');
    await sami.choix('Modifier mon RDV');
    expect(sami.body()).toBe('Ton RDV actuel : mardi 15 déc. à 14h.\nCoupe + barbe : choisis ton nouveau jour 👇');

    await sami.choix('Mardi 15 déc.');
    expect(sami.titles()).toContain('14h'); // son propre créneau compte comme libre
    await sami.choix('Toutes les heures');
    await sami.choix('Plus tard ▸');
    await sami.choix('14h30');
    expect(sami.body()).toBe("Mardi 15 déc. à 14h30 au lieu de mardi 15 déc. à 14h, coupe + barbe, c'est bon ?");
    expect((await allAppointments())[0]!.startsAt.toISOString()).toBe('2026-12-15T13:00:00.000Z'); // pas encore changé

    await sami.choix('Oui');
    const rdvs = await allAppointments();
    expect(rdvs).toHaveLength(1);
    expect(rdvs[0]!.id).toBe(avant!.id);
    expect(rdvs[0]!.startsAt.toISOString()).toBe('2026-12-15T13:30:00.000Z');
    expect(rdvs[0]!.endsAt.toISOString()).toBe('2026-12-15T14:15:00.000Z');
    expect(rdvs[0]!.status).toBe('confirme');
    expect(sami.body().split('\n')[0]).toBe("C'est changé ✅ Ton nouveau RDV avec Karim :");
  });

  it('nouveau créneau pris entre-temps : l’ancien RDV est gardé tel quel', async () => {
    const sami = client('33600000001', 'Sami');
    const yanis = client('33600000002', 'Yanis');
    await reserver(sami, 'Coupe', 'Mardi 15 déc.', '14h');

    await sami.texte('Salut');
    await sami.choix('Modifier mon RDV');
    await sami.choix('Samedi 19 déc.');
    await sami.choix('10h');
    await reserver(yanis, 'Coupe', 'Samedi 19 déc.', '10h');
    await sami.choix('Oui');

    expect(sami.body()).toContain("Aïe, ce créneau vient d'être pris 😕");
    const [rdvSami] = await db.select().from(appointments).where(eq(appointments.clientId, await clientId('33600000001')));
    expect(rdvSami!.startsAt.toISOString()).toBe('2026-12-15T13:00:00.000Z');
    expect(rdvSami!.status).toBe('confirme');
  });

  it('plusieurs RDV : le client choisit lequel dans une liste', async () => {
    const sami = client('33600000001');
    await reserver(sami, 'Coupe', 'Mardi 15 déc.', '14h');
    await reserver(sami, 'Barbe', 'Samedi 19 déc.', '10h');

    await sami.texte('Salut');
    await sami.choix('Modifier mon RDV');
    expect(sami.body()).toBe('Quel RDV tu veux modifier ?');
    expect(sami.titles()).toEqual(['Mardi 15 déc. 14h', 'Samedi 19 déc. 10h']);

    await sami.choix('Samedi 19 déc. 10h');
    expect(sami.body()).toBe('Ton RDV actuel : samedi 19 déc. à 10h.\nBarbe : choisis ton nouveau jour 👇');
  });

  it('« Modifier » sans RDV à venir : on le dit, avec les prestations', async () => {
    const sami = client('33600000001');
    await sami.texte('Salut');
    await post(buttonWebhook({ from: '33600000001', id: 'menu_modifier', title: 'Modifier', wamid: `wamid.IN.${++seq}` }));
    expect(sami.body()).toBe("Tu n'as pas de RDV à venir.\nSalut ! Ici le WhatsApp de Karim ✂️\nChoisis ta prestation pour réserver 👇");
  });
});

describe('annuler', () => {
  it('confirmation, puis RDV annulé et créneau libéré pour les autres', async () => {
    const sami = client('33600000001', 'Sami');
    await reserver(sami);

    await sami.texte('Salut');
    await sami.choix('Annuler mon RDV');
    expect(sami.body()).toBe('Tu annules ton RDV de mardi 15 déc. à 14h (coupe) ?');
    expect(sami.titles()).toEqual(["Oui, j'annule", 'Non, je garde']);

    await sami.choix("Oui, j'annule");
    const [rdv] = await allAppointments();
    expect(rdv).toMatchObject({ status: 'annule', cancelledBy: 'client' });
    expect(rdv!.cancelledAt).not.toBeNull();
    expect(sami.body()).toBe("C'est annulé ✅ Ton RDV de mardi 15 déc. à 14h est bien supprimé.\nPour en reprendre un, écris-moi ici.");

    const yanis = client('33600000002', 'Yanis');
    await yanis.texte('Salut');
    await yanis.choix('Coupe');
    await yanis.choix('Mardi 15 déc.');
    expect(yanis.titles()).toContain('14h');
  });

  it('« Non, je garde » : RDV intact, et aucun message', async () => {
    const sami = client('33600000001');
    await reserver(sami);
    await sami.texte('Salut');
    await sami.choix('Annuler mon RDV');
    const n = meta.sent.length;

    await sami.choix('Non, je garde');
    expect(meta.sent.length).toBe(n);
    expect((await allAppointments())[0]!.status).toBe('confirme');
  });

  it('« Non, je garde » cliqué APRÈS « Oui, j’annule » : « Trop tard », et on repropose de réserver', async () => {
    const sami = client('33600000001');
    await reserver(sami);
    await sami.texte('Salut');
    await sami.choix('Annuler mon RDV');
    const confirmation = sami.last();
    await sami.choix("Oui, j'annule", confirmation);

    // Le bouton est toujours cliquable dans WhatsApp (impossible de le griser).
    await sami.choix('Non, je garde', confirmation);
    expect(sami.body()).toBe("Trop tard, ton RDV est déjà annulé 🙂\nTu veux en reprendre un ?\nChoisis ta prestation 👇");
    expect(sami.titles()).toEqual(['Coupe', 'Coupe + barbe', 'Barbe']);
    expect((await allAppointments())[0]!.status).toBe('annule');

    // Et on peut directement reprendre un RDV depuis cette liste.
    await sami.choix('Coupe');
    expect(sami.body()).toBe('Coupe : choisis ton jour 👇');
  });

  it('ancien bouton « Non, je garde » (sans code) hors confirmation : « plus à jour » + menu', async () => {
    const sami = client('33600000001');
    await reserver(sami);
    await post(buttonWebhook({ from: '33600000001', id: 'annul_non', title: 'Non, je garde', wamid: `wamid.IN.${++seq}` }));
    expect(sami.body()).toBe(
      "Ce message n'est plus à jour 🙂\nSalut ! Ici le WhatsApp de Karim ✂️\n📅 Tu as déjà un RDV mardi 15 déc. à 14h.\nTu veux faire quoi ?",
    );
    expect((await allAppointments())[0]!.status).toBe('confirme');
  });

  it('ancien bouton « Non, je garde » (sans code) pendant la confirmation : RDV gardé, aucun message', async () => {
    const sami = client('33600000001');
    await reserver(sami);
    await sami.texte('Salut');
    await sami.choix('Annuler mon RDV');
    const n = meta.sent.length;
    await post(buttonWebhook({ from: '33600000001', id: 'annul_non', title: 'Non, je garde', wamid: `wamid.IN.${++seq}` }));
    expect(meta.sent.length).toBe(n);
    expect((await allAppointments())[0]!.status).toBe('confirme');
  });

  it('double clic sur « Oui, j’annule » : une seule annulation, un seul message', async () => {
    const sami = client('33600000001');
    await reserver(sami);
    await sami.texte('Salut');
    await sami.choix('Annuler mon RDV');
    const confirmation = sami.last();

    await post(sami.click("Oui, j'annule", confirmation), sami.click("Oui, j'annule", confirmation));
    expect(sami.sent().filter((p) => bodyOf(p).startsWith("C'est annulé"))).toHaveLength(1);
  });
});

describe('fiche du salon (« ℹ️ Infos du salon »)', () => {
  const FICHE = {
    accessInfo: 'Métro Parmentier, 1er étage',
    paymentMethods: 'CB, espèces',
    displayedPrices: 'Coupe 20 € · Enfant 15 €',
    childMinAge: 6,
    latePolicy: 'au-delà de 10 min, le RDV peut être décalé.',
  };

  it('un clic envoie UN message : la fiche (champs remplis) puis le même menu, sans la ligne Infos', async () => {
    await db.update(salons).set(FICHE).where(eq(salons.id, karim.salon.id));
    const sami = client('33600000001');
    await sami.texte('Salut');
    await sami.choix('ℹ️ Infos du salon');

    expect(meta.sent).toHaveLength(2);
    expect(sami.body()).toBe(
      [
        'ℹ️ Salon Test',
        `📍 ${ADRESSE} · Métro Parmentier, 1er étage`,
        '💳 Paiement : CB, espèces',
        '💈 Tarifs : Coupe 20 € · Enfant 15 €',
        '👶 Enfants à partir de 6 ans',
        '⏱️ Retard : au-delà de 10 min, le RDV peut être décalé.',
        '',
        'Choisis ta prestation pour réserver 👇',
      ].join('\n'),
    );
    expect(sami.titles()).toEqual(['Coupe', 'Coupe + barbe', 'Barbe']);

    // On réserve directement depuis ce message.
    await sami.choix('Coupe');
    expect(sami.body()).toBe('Coupe : choisis ton jour 👇');
  });

  it('seulement les champs remplis ; fiche vide : pas de ligne Infos', async () => {
    await db.update(salons).set({ address: null, paymentMethods: 'CB uniquement' }).where(eq(salons.id, karim.salon.id));
    const sami = client('33600000001');
    await sami.texte('Salut');
    await sami.choix('ℹ️ Infos du salon');
    expect(sami.body()).toBe('ℹ️ Salon Test\n💳 Paiement : CB uniquement\n\nChoisis ta prestation pour réserver 👇');

    await db.update(salons).set({ paymentMethods: '   ' }).where(eq(salons.id, karim.salon.id));
    await sami.texte('Salut');
    expect(sami.titles()).toEqual(['Coupe', 'Coupe + barbe', 'Barbe']);
  });

  it('le seed de démo (npm run db:seed-agenda) remplit une fiche complète et le lien d’avis', async () => {
    await installDemoAgenda(db, {
      barberId: karim.barber.id,
      salonId: karim.salon.id,
      today: '2026-12-14',
      withProfile: true,
      reviewUrl: 'https://g.page/r/demo/review',
    });
    const sami = client('33600000001');
    await sami.texte('Salut');
    await sami.choix('ℹ️ Infos du salon');
    expect(sami.body().split('\n')).toEqual([
      'ℹ️ Salon Test',
      `📍 ${ADRESSE} · Métro Parmentier (ligne 3)`,
      '💳 Paiement : CB, espèces',
      '💈 Tarifs : Coupe 20 € · Coupe + barbe 25 € · Barbe 12 € · Enfant 15 €',
      '👶 Enfants à partir de 4 ans',
      '⏱️ Retard : au-delà de 10 min, le RDV peut être décalé.',
      '',
      'Choisis ta prestation pour réserver 👇',
    ]);
    const [salon] = await db.select().from(salons).where(eq(salons.id, karim.salon.id));
    expect(salon!.googleReviewUrl).toBe('https://g.page/r/demo/review');
  });

  it('barber loueur : seuls l’adresse et l’accès viennent du salon (ses prix et règles sont les siens)', async () => {
    await db.update(salons).set(FICHE).where(eq(salons.id, karim.salon.id));
    await db.update(barbers).set({ status: 'loueur' }).where(eq(barbers.id, karim.barber.id));
    const sami = client('33600000001');
    await sami.texte('Salut');
    await sami.choix('ℹ️ Infos du salon');
    expect(sami.body()).toBe(`ℹ️ Salon Test\n📍 ${ADRESSE} · Métro Parmentier, 1er étage\n\nChoisis ta prestation pour réserver 👇`);

    // Sans adresse ni accès, rien à montrer à ses clients : pas de ligne Infos.
    await db.update(salons).set({ address: null, accessInfo: null }).where(eq(salons.id, karim.salon.id));
    await sami.texte('Salut');
    expect(sami.titles()).toEqual(['Coupe', 'Coupe + barbe', 'Barbe']);
  });

  it('barber loueur : sa propre fiche (réglée sur son écran) remplace celle du salon', async () => {
    await db.update(salons).set(FICHE).where(eq(salons.id, karim.salon.id));
    await db
      .update(barbers)
      .set({ status: 'loueur', paymentMethods: 'Espèces seulement', latePolicy: 'au-delà de 5 min, RDV perdu.' })
      .where(eq(barbers.id, karim.barber.id));
    const sami = client('33600000001');
    await sami.texte('Salut');
    await sami.choix('ℹ️ Infos du salon');
    expect(sami.body()).toContain('Espèces seulement');
    expect(sami.body()).toContain('au-delà de 5 min, RDV perdu.');
    expect(sami.body()).not.toContain(FICHE.paymentMethods!);
  });
});

describe('PS avis Google dans « C’est calé »', () => {
  const LIEN = 'https://g.page/r/salon-test/review';
  const PS = `Un avis Google aide beaucoup le salon → ${LIEN}`;
  const setSalon = (v: Partial<typeof salons.$inferInsert>) => db.update(salons).set(v).where(eq(salons.id, karim.salon.id));
  const setClient = (waId: string, v: Partial<typeof clients.$inferInsert>) => db.update(clients).set(v).where(eq(clients.waId, waId));
  const lastPsAt = async (waId: string) => (await db.select().from(clients).where(eq(clients.waId, waId)))[0]!.lastReviewPsAt;

  /** Parcours jusqu'au « Oui », en notant d'abord le nombre de RDV honorés du client. */
  async function reserverHabitue(c: ReturnType<typeof client>, waId: string, honores: number, jour = 'Mardi 15 déc.', heure = '14h') {
    await c.texte('Salut');
    await setClient(waId, { honoredCount: honores });
    await c.choix('Coupe');
    await c.choix(jour);
    await c.choix(heure);
    await c.choix('Oui');
  }

  it('habitué (3 RDV honorés) et lien renseigné : PS en dernière ligne, date du PS notée', async () => {
    await setSalon({ googleReviewUrl: LIEN });
    const sami = client('33600000001');
    await reserverHabitue(sami, '33600000001', 3);

    expect(sami.body()).toBe(
      [
        "C'est calé avec Karim ✅",
        '📅 Mardi 15 décembre à 14h',
        '✂️ Coupe · 20 €',
        `📍 Salon Test, ${ADRESSE}`,
        '',
        'Pour modifier ou annuler, écris-moi ici.',
        '',
        PS,
      ].join('\n'),
    );
    expect((await lastPsAt('33600000001'))?.toISOString()).toBe(LUNDI_9H.toISOString());
    const keys = (await db.select().from(outboundMessages)).map((o) => o.messageKey);
    expect(keys).toContain('confirmation_rdv+ps_avis');
  });

  it('au plus un PS tous les 60 jours', async () => {
    await setSalon({ googleReviewUrl: LIEN });
    const sami = client('33600000001');
    await reserverHabitue(sami, '33600000001', 3);
    expect(sami.body()).toContain(PS);

    await reserverHabitue(sami, '33600000001', 3, 'Mardi 15 déc.', '16h');
    expect(sami.body()).toMatch(/^C'est calé/);
    expect(sami.body()).not.toContain('avis Google');

    now = new Date(LUNDI_9H.getTime() + 59 * 24 * 3600 * 1000);
    await reserverHabitue(sami, '33600000001', 3, '1', '1');
    expect(sami.body()).toMatch(/^C'est calé/);
    expect(sami.body()).not.toContain('avis Google');

    now = new Date(LUNDI_9H.getTime() + 60 * 24 * 3600 * 1000);
    await reserverHabitue(sami, '33600000001', 3, '1', '1');
    expect(sami.body()).toContain(PS);
    expect((await lastPsAt('33600000001'))?.toISOString()).toBe(now.toISOString());
  });

  it('pas de PS : moins de 3 RDV honorés, option désactivée, pas de lien', async () => {
    const sami = client('33600000001');
    await setSalon({ googleReviewUrl: LIEN });
    await reserverHabitue(sami, '33600000001', 2, 'Mardi 15 déc.', '14h');
    expect(sami.body()).toMatch(/^C'est calé/);
    expect(sami.body()).not.toContain('avis Google');

    await setSalon({ reviewPsEnabled: false });
    await reserverHabitue(sami, '33600000001', 3, 'Mardi 15 déc.', '16h');
    expect(sami.body()).not.toContain('avis Google');

    await setSalon({ reviewPsEnabled: true, googleReviewUrl: null });
    await reserverHabitue(sami, '33600000001', 3, 'Mardi 15 déc.', '12h');
    expect(sami.body()).not.toContain('avis Google');
    expect(await lastPsAt('33600000001')).toBeNull();
  });

  it('pas de PS sur une modification (« C’est changé »)', async () => {
    await setSalon({ googleReviewUrl: LIEN });
    const sami = client('33600000001');
    await reserverHabitue(sami, '33600000001', 3);
    await setClient('33600000001', { lastReviewPsAt: null });

    await sami.texte('Salut');
    await sami.choix('Modifier mon RDV');
    await sami.choix('Samedi 19 déc.');
    await sami.choix('11h');
    await sami.choix('Oui');
    expect(sami.body().split('\n')[0]).toBe("C'est changé ✅ Ton nouveau RDV avec Karim :");
    expect(sami.body()).not.toContain('avis Google');
    expect(await lastPsAt('33600000001')).toBeNull();
  });
});

async function clientId(waId: string): Promise<string> {
  const [row] = await db.select({ id: clients.id }).from(clients).where(eq(clients.waId, waId));
  return row!.id;
}
