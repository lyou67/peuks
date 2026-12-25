/**
 * Banc d'essai de bout en bout (étape 4B) : vraie app Fastify, vrai Postgres en mémoire, faux Meta,
 * horloge qu'on avance à la main. Les clients cliquent EXACTEMENT comme avec `npm run simulate`.
 *
 * Agenda de Karim installé un lundi 14 décembre 2026 à 9h (Paris) : mardi → samedi 10h-13h et
 * 14h-19h, jour off jeudi 17, créneau bloqué mercredi 16 de 15h à 16h.
 */
import { and, eq } from 'drizzle-orm';
import { buildApp, FORM_PATH, type App } from '../src/app.js';
import type { Db } from '../src/db/client.js';
import { installDemoAgenda } from '../src/db/demo-agenda.js';
import { appointments, clients, jobs, outboundMessages, salons, whatsappNumbers } from '../src/db/schema.js';
import { encryptAsPhone, generateFlowKey, publicPem, readFlowKey } from '../src/flows/crypto.js';
import type { Policy } from '../src/reminders/rules.js';
import { createSender } from '../src/whatsapp/sender.js';
import { signBody } from '../src/whatsapp/signature.js';
import { extractOptions, pickOption } from '../src/whatsapp/simulation.js';
import { clickWebhook, createTestDb, fakeGraphApi, seedBarber, textWebhook } from './helpers.js';

export const SECRET = 'secret-test';
/** Lundi 14 décembre 2026, 9h à Paris. */
export const LUNDI_9H = '2026-12-14T08:00:00Z';

export type Payload = Record<string, unknown>;
const FLOW_KEY = readFlowKey(generateFlowKey());

export async function createHarness(opts: { policy?: Partial<Policy>; start?: string; publicBaseUrl?: string; sessionSecret?: string; form?: boolean; maxForm?: number } = {}) {
  const { db } = await createTestDb();
  const karim = await seedBarber(db, { firstName: 'Karim' });
  await installDemoAgenda(db, { barberId: karim.barber.id, salonId: karim.salon.id, today: '2026-12-14', address: '12 rue Oberkampf, 75011 Paris' });
  if (opts.form) {
    await db.update(whatsappNumbers).set({ flowId: 'flow1' }).where(eq(whatsappNumbers.id, karim.number.id));
    await db.update(salons).set({ bookingFormEnabled: true }).where(eq(salons.id, karim.salon.id));
  }
  const meta = fakeGraphApi();
  let now = new Date(opts.start ?? LUNDI_9H);
  const clock = () => now;
  const app: App = buildApp({
    db,
    sender: createSender(db, meta.api, { clock }),
    metaAppSecret: SECRET,
    whatsappVerifyToken: 'v',
    logLevel: 'silent',
    now: clock,
    ...(opts.policy ? { policy: opts.policy } : {}),
    ...(opts.publicBaseUrl ? { publicBaseUrl: opts.publicBaseUrl } : {}),
    ...(opts.sessionSecret ? { sessionSecret: opts.sessionSecret } : {}),
    ...(opts.form ? { flowPrivateKey: FLOW_KEY } : {}),
    ...(opts.maxForm ? { maxBotMessagesPerBookingForm: opts.maxForm } : {}),
  });
  let seq = 0;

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

  const ts = () => String(Math.floor(now.getTime() / 1000));
  const bodyOf = (p: Payload): string => {
    if (p.type === 'text') return (p.text as { body: string }).body;
    if (p.type === 'template') return JSON.stringify(p.template);
    return (p.interactive as { body: { text: string } }).body.text;
  };

  /** Un faux client WhatsApp. */
  function client(from: string, name = 'Sami', phoneNumberId?: string) {
    const sent = () =>
      meta.sent.filter((s) => s.payload.to === from && (!phoneNumberId || s.phoneNumberId === phoneNumberId)).map((s) => s.payload);
    const c = {
      from,
      sent,
      last(): Payload {
        const all = sent();
        if (all.length === 0) throw new Error(`${name} n'a reçu aucun message`);
        return all.at(-1)!;
      },
      body: () => bodyOf(c.last()),
      titles: () => extractOptions(c.last()).map((o) => o.title),
      texte: (text: string) => post(textWebhook({ from, name, text, phoneNumberId, wamid: `wamid.IN.${++seq}`, timestamp: ts() })),
      click(choice: string, message: Payload = c.last()) {
        const options = extractOptions(message);
        const option = pickOption(options, choice);
        if (!option) throw new Error(`Option « ${choice} » absente. Options : ${options.map((o) => o.title).join(' | ')}`);
        return clickWebhook(option, { from, name, phoneNumberId, wamid: `wamid.IN.${++seq}`, timestamp: ts() });
      },
      choix: (choice: string, message?: Payload) => post(c.click(choice, message)),
      /** Clic sur un identifiant précis (offre de place libérée…), comme un bouton de modèle. */
      pressId: (id: string, title = 'bouton') =>
        post(clickWebhook({ kind: 'template', id, title }, { from, name, phoneNumberId, wamid: `wamid.IN.${++seq}`, timestamp: ts() })),
      clickId: (id: string, title = 'bouton') =>
        clickWebhook({ kind: 'template', id, title }, { from, name, phoneNumberId, wamid: `wamid.IN.${++seq}`, timestamp: ts() }),
    };
    return c;
  }
  type Client = ReturnType<typeof client>;

  /** Une demande du téléphone au formulaire, sans traiter les tâches ensuite. */
  async function callForm(body: object) {
    const p = encryptAsPhone({ version: '3.0', ...body }, publicPem(FLOW_KEY));
    const raw = JSON.stringify(p.payload);
    const res = await app.inject({
      method: 'POST',
      url: FORM_PATH,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(raw, SECRET) },
      payload: raw,
    });
    return { status: res.statusCode, body: res.statusCode === 200 ? (p.read(res.body) as { screen: string; data: Record<string, any> }) : null };
  }
  /** Le formulaire du dernier message reçu (ou d'un message donné). */
  function formulaire(c: Client, message: Payload = c.last()) {
    const p = (message as any).interactive?.action?.parameters;
    if (!p?.flow_token) throw new Error(`Pas de formulaire : ${bodyOf(message)}`);
    const token = p.flow_token as string;
    const call = (body: object) => callForm({ flow_token: token, ...body });
    const expectOk = (r: Awaited<ReturnType<typeof call>>) => {
      if (!r.body) throw new Error(`Formulaire refusé (${r.status})`);
      return r.body;
    };
    const f = {
      token,
      bouton: p.flow_cta as string,
      call,
      ouvrir: async () => expectOk(await call({ action: 'INIT' })),
      retour: async () => expectOk(await call({ action: 'BACK' })),
      async etape(etape: string, data: object = {}) {
        const r = expectOk(await call({ action: 'data_exchange', data: { etape, ...data } }));
        if (r.screen === 'SUCCESS') await app.drainBackground();
        return r;
      },
    };
    return f;
  }

  /** Parcours complet jusqu'au « Oui ». */
  async function reserver(c: Client, prestation = 'Coupe', jour = 'Mardi 15 déc.', heure = '14h') {
    await c.texte('Salut');
    await c.choix(prestation);
    await c.choix(jour);
    await c.choix(heure);
    await c.choix('Oui');
  }

  const appointmentsOf = async (waId: string) => {
    const rows = await db
      .select({ a: appointments })
      .from(appointments)
      .innerJoin(clients, eq(clients.id, appointments.clientId))
      .where(eq(clients.waId, waId));
    return rows.map((r) => r.a);
  };
  const clientRow = async (waId: string) => {
    const [c] = await db.select().from(clients).where(eq(clients.waId, waId));
    return c!;
  };
  const jobsOf = (type: string) => db.select().from(jobs).where(eq(jobs.type, type));
  const outboundOf = (purpose: (typeof outboundMessages.$inferSelect)['purpose']) =>
    db.select().from(outboundMessages).where(eq(outboundMessages.purpose, purpose));

  return {
    db,
    app,
    meta,
    karim,
    client,
    formulaire,
    callForm,
    reserver,
    post,
    appointmentsOf,
    clientRow,
    jobsOf,
    outboundOf,
    get now() {
      return now;
    },
    setNow(d: string | Date) {
      now = new Date(d);
    },
    /** Traite toutes les tâches dues à l'heure courante. */
    run: () => app.drainBackground(),
    /** Se place à cette heure puis traite les tâches dues. */
    async at(d: string | Date) {
      now = new Date(d);
      await app.drainBackground();
    },
    /** Ferme la fenêtre de 24 h du client (dernier message il y a 3 jours). */
    async closeWindow(waId: string) {
      await db.update(clients).set({ lastMessageAt: new Date(now.getTime() - 3 * 24 * 3_600_000) }).where(eq(clients.waId, waId));
    },
    async close() {
      await app.close();
    },
  };
}

export type Harness = Awaited<ReturnType<typeof createHarness>>;
export { and, eq };
export type { Db };
