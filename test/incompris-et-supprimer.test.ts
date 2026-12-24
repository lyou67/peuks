/** Messages non compris, réponse aux vocaux et aux photos, et « SUPPRIMER ». */
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addManualAppointment } from '../src/agenda/manual.js';
import { listServices } from '../src/agenda/settings.js';
import { parisDateTime } from '../src/agenda/time.js';
import {
  appointments,
  barbers,
  clients,
  conversations,
  inboundEvents,
  jobs,
  misunderstoodMessages,
  outboundMessages,
  waitlistEntries,
  whatsappNumbers,
} from '../src/db/schema.js';
import { maskPersonal } from '../src/incompris/record.js';
import { misunderstoodReport } from '../src/incompris/report.js';
import { eraseClient, isEraseWord, listErasedCancellations } from '../src/privacy/erase.js';
import { purge } from '../src/privacy/jobs.js';
import { signBody } from '../src/whatsapp/signature.js';
import { statusWebhook } from './helpers.js';
import { createHarness, SECRET, type Harness } from './harness.js';

const SAMI = '33612345678';
const VOCAL = 'Je ne lis pas encore les vocaux';
const PHOTO = 'Je ne vois pas les photos, montre-la à Karim au salon';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await h.close();
});

let seq = 0;
/** Un vocal, une photo, un sticker… tel que Meta l'envoie. */
async function media(from: string, type: string, wamid = `wamid.MEDIA.${from}.${++seq}`) {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: h.karim.number.phoneNumberId },
              contacts: [{ wa_id: from, profile: { name: 'Sami' } }],
              messages: [{ id: wamid, from, timestamp: String(Math.floor(h.now.getTime() / 1000)), type, [type]: { id: 'x' } }],
            },
          },
        ],
      },
    ],
  });
  await h.app.inject({ method: 'POST', url: '/webhook', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(body, SECRET) }, payload: body });
  await h.app.drainBackground();
}
const habitual = () => h.db.update(whatsappNumbers).set({ kind: 'coexistence' }).where(eq(whatsappNumbers.id, h.karim.number.id));
const recorded = async () =>
  (await h.db.select().from(misunderstoodMessages).orderBy(misunderstoodMessages.createdAt)).map((r) => ({ type: r.type, body: r.body, step: r.step }));

describe('numéro dédié à Peuks', () => {
  it('texte hors menu enregistré avec son étape ; un simple bonjour ne l’est pas', async () => {
    const sami = h.client(SAMI, 'Sami');
    await sami.texte('Salut Karim 👋');
    expect(await recorded()).toEqual([]);
    await sami.texte('tu peux me prendre ce soir ? mon num 06 12 34 56 78');
    expect(await recorded()).toEqual([{ type: 'texte', body: 'tu peux me prendre ce soir ? mon num [numéro]', step: 'menu' }]);
  });

  it('premier message en texte libre : enregistré, étape « aucune »', async () => {
    await h.client(SAMI).texte('Salam, une coupe samedi ?');
    expect(await recorded()).toMatchObject([{ step: 'aucune' }]);
  });

  it('vocal : « je ne lis pas encore les vocaux » + menu, une seule fois jusqu’au prochain clic', async () => {
    const sami = h.client(SAMI);
    await media(SAMI, 'audio');
    expect(sami.body()).toContain(VOCAL);
    expect(sami.titles()).toContain('Coupe');
    await media(SAMI, 'audio');
    expect(sami.sent()).toHaveLength(1);
    await sami.choix('Coupe');
    await media(SAMI, 'audio');
    expect(sami.body()).toContain(VOCAL);
    expect(sami.titles()).toContain('Mardi 15 déc.');
    expect(await recorded()).toEqual([
      { type: 'vocal', body: null, step: 'aucune' },
      { type: 'vocal', body: null, step: 'menu' },
      { type: 'vocal', body: null, step: 'jour' },
    ]);
  });

  it('photo : sa propre phrase, une fois aussi ; sticker : toujours rien', async () => {
    const sami = h.client(SAMI);
    await media(SAMI, 'audio');
    await media(SAMI, 'image');
    expect(sami.body()).toContain(PHOTO);
    await media(SAMI, 'image');
    await media(SAMI, 'audio');
    await media(SAMI, 'sticker');
    expect(sami.sent()).toHaveLength(2);
  });
});

describe('numéro habituel d’un barber', () => {
  beforeEach(habitual);

  it('hors parcours : ni réponse ni enregistrement', async () => {
    const sami = h.client(SAMI);
    await media(SAMI, 'audio');
    await media(SAMI, 'image');
    expect(sami.sent()).toHaveLength(0);
    await sami.texte('frérot tu viens au foot ?'); // le menu part comme avant, rien n'est gardé
    expect(sami.sent()).toHaveLength(1);
    expect(await recorded()).toEqual([]);
  });

  it('pendant un parcours : réponse et enregistrement', async () => {
    const sami = h.client(SAMI);
    await sami.texte('Salut');
    await media(SAMI, 'image');
    expect(sami.body()).toContain(PHOTO);
    await sami.texte('je sais pas quoi prendre');
    expect((await recorded()).map((r) => r.type)).toEqual(['photo', 'texte']);
  });
});

describe('masquage et durée', () => {
  it('numéros et adresses e-mail masqués, heures et dates gardées', () => {
    expect(maskPersonal('appelle le +33 6 12 34 56 78 ou (06).12.34.56.78')).toBe('appelle le [numéro] ou [numéro]');
    expect(maskPersonal('écris à sami.d+x@exemple.co.uk stp')).toBe('écris à [e-mail] stp');
    expect(maskPersonal('samedi 14h30 ou 15h, le 26/12/2026')).toBe('samedi 14h30 ou 15h, le 26/12/2026');
    const long = maskPersonal(`${'a'.repeat(495)} 0612345678`);
    expect([...long]).toHaveLength(500);
    expect(long).not.toMatch(/\d/);
  });

  it('le texte d’un traitement raté ne reste pas au-delà de 60 jours', async () => {
    await h.db.insert(jobs).values({
      type: 'webhook_event',
      runAt: h.now,
      status: 'echec',
      payload: { event: { from: SAMI, text: 'coucou' } },
      createdAt: new Date('2026-10-01T10:00:00Z'),
    });
    await purge(h.db, h.now);
    expect(await h.db.select().from(jobs)).toEqual([]);
  });

  it('après 60 jours : plus de texte ni de lien avec la personne ; date, type et numéro gardés 12 mois', async () => {
    await h.client(SAMI).texte('une coupe demain ?');
    const at = (days: number) => new Date(h.now.getTime() - days * 24 * 60 * 60_000);
    const age = async (days: number) => {
      await h.db.update(misunderstoodMessages).set({ createdAt: at(days) });
      await h.db.update(inboundEvents).set({ receivedAt: at(days) });
      await h.db.update(outboundMessages).set({ createdAt: at(days) });
      await h.db.update(jobs).set({ createdAt: at(days) });
      await purge(h.db, h.now);
    };

    await age(59);
    expect(await recorded()).toHaveLength(1);
    expect((await h.db.select().from(inboundEvents))[0]!.clientId).not.toBeNull();

    const [before] = await h.db.select().from(inboundEvents);
    await age(61);
    expect(await recorded()).toEqual([]);
    const [kept] = await h.db.select().from(inboundEvents);
    expect(kept).toMatchObject({ clientId: null, wamid: `purge:${before!.id}`, eventKey: `purge:${before!.id}`, detail: 'text', error: null });
    expect(kept).toMatchObject({ phoneNumberId: before!.phoneNumberId, whatsappNumberId: before!.whatsappNumberId, receivedAt: at(61) });
    expect((await h.db.select().from(outboundMessages)).map((m) => m.sendKey)).toEqual([null]);
    expect(await h.db.select().from(jobs).where(eq(jobs.type, 'webhook_event'))).toEqual([]);
    // Le coût des messages envoyés n'est pas touché, et repasser ne change rien.
    expect(await h.db.select().from(outboundMessages)).toHaveLength(1);
    await purge(h.db, h.now);
    expect(await h.db.select().from(inboundEvents)).toHaveLength(1);

    await age(366);
    expect(await h.db.select().from(inboundEvents)).toEqual([]);
  });
});

/** Plus aucune trace du numéro ni des identifiants Meta de ce client, dans aucune table. */
async function expectNoTrace(wamids: string[]) {
  const tables = ['clients', 'appointments', 'inbound_events', 'outbound_messages', 'jobs', 'conversations', 'misunderstood_messages', 'waitlist_entries'];
  for (const table of tables) {
    const res = await h.db.execute(sql.raw(`select * from ${table}`));
    const text = JSON.stringify((res as unknown as { rows: unknown[] }).rows);
    expect(text, table).not.toContain(SAMI);
    for (const wamid of wamids) expect(text, `${table} ${wamid}`).not.toContain(`"${wamid}`);
  }
}

describe('SUPPRIMER', () => {
  it('le mot seul, sans tenir compte des majuscules ni des espaces', () => {
    expect(['SUPPRIMER', 'supprimer', ' Sup primer ', 's u p p r i m e r'].every(isEraseWord)).toBe(true);
    expect(['supprimer mon rdv', 'supprime', 'SUPPRIMER !'].some(isEraseWord)).toBe(false);
  });

  it('demande confirmation ; « Non » ne touche à rien', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await sami.texte('supprimer');
    expect(sami.body()).toBe("Je supprime tes infos et j'annule tes RDV à venir ?");
    expect(sami.titles()).toEqual(['Oui, supprimer', 'Non']);
    await sami.choix('Non');
    expect(sami.body()).toBe('Ok, je ne supprime rien 🙂');
    expect(await h.db.select().from(clients)).toHaveLength(1);
    expect((await h.db.select().from(appointments))[0]!.status).toBe('confirme');
  });

  it('« Oui » : RDV annulé, place proposée, barber prévenu, données effacées, confirmation ; les autres intacts', async () => {
    await h.db.update(barbers).set({ personalPhone: '33700000009' }).where(eq(barbers.id, h.karim.barber.id));
    const sami = h.client(SAMI);
    await h.reserver(sami); // mardi 14h
    const autre = h.client('33699999999', 'Yanis');
    await autre.texte('Salut');
    await h.db.insert(waitlistEntries).values({
      clientId: (await h.db.select().from(clients).where(eq(clients.waId, autre.from)))[0]!.id,
      barberId: h.karim.barber.id,
      salonId: h.karim.salon.id,
      wantedFrom: parisDateTime('2026-12-15', 12 * 60),
      wantedTo: parisDateTime('2026-12-15', 19 * 60),
      expiresAt: parisDateTime('2026-12-15', 19 * 60),
    });
    await sami.texte('une question perso, mon mail sami@exemple.fr');
    await sami.texte('SUPPRIMER');
    const question = sami.last();
    await sami.choix('Oui, supprimer', question);

    expect(sami.body()).toBe("C'est fait ✅ Tes infos sont supprimées et tes RDV à venir sont annulés.");
    const [rdv] = await h.db.select().from(appointments);
    expect(rdv).toMatchObject({ status: 'annule', cancelledBy: 'client', clientId: null });
    expect((await h.db.select().from(clients)).map((c) => c.waId)).toEqual([autre.from]);
    expect(await recorded()).toEqual([]);
    expect(autre.body()).toContain('14h'); // l'offre de la place libérée
    const barberMessages = h.meta.sent.filter((s) => s.payload.to === '33700000009');
    expect(JSON.stringify(barberMessages)).toContain('peuks_rdv_annule'); // fenêtre fermée : modèle
    expect(JSON.stringify(barberMessages)).not.toContain('Sami');
    expect(await listErasedCancellations(h.db, h.karim.barber.id, h.now)).toHaveLength(1);

    const incoming = (await h.db.select().from(inboundEvents)).map((e) => e.wamid);
    expect(incoming.filter((w) => w.startsWith('efface:')).length).toBeGreaterThan(5);
    await expectNoTrace([1, 2, 3, 4, 5].map((n) => `wamid.IN.${n}`));
  });

  it('double clic sur « Oui » : une seule confirmation, sa fiche n’est pas recréée', async () => {
    const sami = h.client(SAMI);
    await sami.texte('SUPPRIMER');
    const question = sami.last();
    await sami.choix('Oui, supprimer', question);
    const count = sami.sent().length;
    await sami.choix('Oui, supprimer', question);
    expect(sami.sent()).toHaveLength(count);
    expect(await h.db.select().from(clients)).toHaveLength(0);
    expect(await h.db.select().from(conversations)).toHaveLength(0);
  });

  it('un statut Meta arrivé après l’effacement est rattaché sans réécrire l’identifiant', async () => {
    const sami = h.client(SAMI);
    await sami.texte('SUPPRIMER');
    await sami.choix('Oui, supprimer');
    const last = h.meta.sent.length;
    const wamid = `wamid.SORTANT${last}`;
    const body = JSON.stringify(statusWebhook({ wamid, status: 'delivered', phoneNumberId: h.karim.number.phoneNumberId }));
    await h.app.inject({ method: 'POST', url: '/webhook', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(body, SECRET) }, payload: body });
    await h.app.drainBackground();
    const delivered = await h.db.select().from(outboundMessages).where(and(eq(outboundMessages.messageKey, 'suppression_faite'), eq(outboundMessages.status, 'delivered')));
    expect(delivered).toHaveLength(1);
    await expectNoTrace([wamid]);
  });

  it('client:supprimer : même résultat, confirmation si la fenêtre est ouverte', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    const dry = await eraseClient(h.db, { waId: SAMI, now: h.now, apply: false, confirmByJob: true });
    expect(dry).toMatchObject({ clients: 1, confirmation: 'planifiee' });
    expect(dry.cancelled).toHaveLength(1);
    await eraseClient(h.db, { waId: SAMI, now: h.now, apply: true, confirmByJob: true });
    await h.app.drainBackground();
    expect(sami.body()).toContain('Tes infos sont supprimées');
    expect((await h.db.select().from(appointments))[0]!.status).toBe('annule');
    expect((await h.db.select().from(jobs).where(eq(jobs.status, 'echec')))).toEqual([]);
    await expectNoTrace([1, 2, 3, 4, 5].map((n) => `wamid.IN.${n}`));
  });

  it('sans WhatsApp (RDV saisi à la main) : annulé et anonymisé, confirmation à faire soi-même', async () => {
    const [coupe] = await listServices(h.db, h.karim.barber.id);
    await addManualAppointment(h.db, { barberId: h.karim.barber.id, serviceId: coupe!.id, startsAt: parisDateTime('2026-12-15', 14 * 60), firstName: 'Momo', phone: SAMI, now: h.now });
    const r = await eraseClient(h.db, { waId: SAMI, now: h.now, apply: true, confirmByJob: true });
    expect(r).toMatchObject({ clients: 0, appointments: 1, confirmation: 'a_faire' });
    await h.app.drainBackground();
    expect((await h.db.select().from(appointments))[0]).toMatchObject({ status: 'annule', manualFirstName: null, manualPhone: null });
  });
});

describe('npm run incompris', () => {
  it('par semaine : messages, part des conversations, abandon, derniers messages', async () => {
    const at = (iso: string) => new Date(iso);
    const add = async (waId: string) =>
      (await h.db.insert(clients).values({ whatsappNumberId: h.karim.number.id, waId }).returning())[0]!.id;
    const message = (clientId: string, iso: string, n: number) =>
      h.db.insert(inboundEvents).values({ eventKey: `k${n}`, kind: 'message', wamid: `k${n}`, phoneNumberId: '1', clientId, detail: 'text', receivedAt: at(iso) });
    const missed = (clientId: string, iso: string, body: string) =>
      h.db.insert(misunderstoodMessages).values({ clientId, type: 'texte', body, step: 'menu', createdAt: at(iso) });
    const [a, b, c] = [await add('33600000011'), await add('33600000012'), await add('33600000013')];
    // A : non compris, puis réserve. B : non compris, abandonne. C : rien d'incompris, réserve.
    await message(a, '2026-12-15T10:00:00Z', 1);
    await missed(a, '2026-12-15T10:00:00Z', 'un');
    await message(b, '2026-12-15T11:00:00Z', 2);
    await missed(b, '2026-12-15T11:00:00Z', 'deux');
    await message(c, '2026-12-16T11:00:00Z', 3);
    for (const [clientId, iso] of [
      [a, '2026-12-15T10:05:00Z'],
      [c, '2026-12-16T11:05:00Z'],
    ] as const) {
      await h.db.insert(appointments).values({
        barberId: h.karim.barber.id,
        clientId,
        startsAt: at(iso),
        endsAt: at(iso.replace(':05:', ':35:')),
        status: 'confirme',
        createdAt: at(iso),
        confirmedAt: at(iso),
      });
    }
    const report = await misunderstoodReport(h.db, at('2026-12-18T10:00:00Z'));
    expect(report.weeks).toEqual([
      {
        week: '2026-12-14',
        conversations: 3,
        messages: 2,
        withMisunderstood: 2,
        abandon: { abandoned: 1, of: 2 },
        abandonOthers: { abandoned: 0, of: 1 },
      },
    ]);
    expect(report.last.map((m) => [m.body, m.booked])).toEqual([
      ['deux', false],
      ['un', true],
    ]);
  });
});
