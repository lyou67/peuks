/**
 * Serveur HTTP Fastify : /health, GET /webhook (vérification Meta), POST /webhook (événements).
 * Construit à partir de dépendances injectées pour pouvoir être testé sans réseau ni Supabase.
 */
import Fastify, { LogController } from 'fastify';
import { timingSafeEqual, type KeyObject } from 'node:crypto';
import { FORM_REFUSED_JOB, formRefusedHandler, type HandlerDeps } from './bot/handle-event.js';
import { systemClock } from './clock.js';
import type { Db } from './db/client.js';
import { BARBER_CHANGE_JOB, barberChangeHandler } from './agenda/barber-change.js';
import { DELAY_ALERT_JOB, delayAlertHandler } from './delays/alerts.js';
import { CHECKIN_JOB, checkinHandler } from './delays/checkin.js';
import { clientLateHandlers } from './delays/client-late.js';
import { appFileRoutes } from './web/app-files.js';
import { publicRoutes } from './web/public.js';
import { FORM_DONE_JOB, formDoneHandler } from './flows/after.js';
import { createBookingForm } from './flows/booking.js';
import { registerFlowEndpoint } from './flows/endpoint.js';
import { createFormGuard, SLOW_MS } from './flows/guard.js';
import { fr } from './messages/fr.js';
import { IMPREVU_JOB, imprevuHandler } from './imprevu/imprevu.js';
import { privacyHandlers } from './privacy/jobs.js';
import { findAlerts } from './monitoring/surveillance.js';
import { enqueueWebhookEvent, WEBHOOK_JOB, webhookJobHandler } from './jobs/webhook-job.js';
import { createWorker, type JobHandler } from './jobs/worker.js';
import { reminderHandlers } from './reminders/jobs.js';
import { DEFAULT_POLICY, type Policy } from './reminders/rules.js';
import { summaryHandlers } from './summary/job.js';
import { ENTRY_EXPIRE_JOB, entryExpireHandler } from './waitlist/entries.js';
import { FREED_SLOT_JOB, freedSlotHandler, OFFER_EXPIRE_JOB, offerExpireHandler } from './waitlist/offers.js';
import { parseWebhook } from './whatsapp/parse.js';
import type { Sender } from './whatsapp/sender.js';
import { webRoutes } from './web/routes.js';
import { isValidSignature } from './whatsapp/signature.js';

/** L'adresse donnée à Meta : PUBLIC_BASE_URL + ce chemin. */
export const FORM_PATH = '/formulaire';

export interface AppDeps {
  db: Db;
  sender: Sender;
  metaAppSecret: string;
  whatsappVerifyToken: string;
  logLevel?: string;
  /** Horloge (remplaçable dans les tests). */
  now?: () => Date;
  /** MAX_BOT_MESSAGES_PER_BOOKING */
  maxBotMessagesPerBooking?: number;
  /** MAX_BOT_MESSAGES_PER_BOOKING_FORM */
  maxBotMessagesPerBookingForm?: number;
  /** FLOW_PRIVATE_KEY : déchiffre les réponses au formulaire. Absente : les boutons partout. */
  flowPrivateKey?: KeyObject;
  /** SESSION_SECRET de l'écran barber. Absent : l'écran répond « pas configuré », le bot marche. */
  sessionSecret?: string;
  /** PUBLIC_BASE_URL : adresse publique, pour fabriquer les liens d'accès. */
  publicBaseUrl?: string;
  /** Cookies « Secure » (HTTPS seulement) : vrai en production. */
  secureCookies?: boolean;
  /** Autres types de tâches du worker (ajoutés à celles des rappels et de la liste d'attente). */
  jobHandlers?: Record<string, JobHandler>;
  /** Règles métier (LATE_CANCEL_HOURS, durée des offres…). Défaut : DEFAULT_POLICY. */
  policy?: Partial<Policy>;
  /** Attente du worker entre deux tours quand il n'y a rien à faire (WORKER_POLL_MS). */
  workerPollMs?: number;
  /** Vérifie le token Meta pour /surveillance (absent en simulation). */
  checkMeta?: () => Promise<string | null>;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function buildApp(deps: AppDeps) {
  const app = Fastify({
    logger: {
      level: deps.logLevel ?? 'info',
      // Jamais de secret ni de donnée perso dans les logs.
      redact: ['req.headers.authorization', 'req.headers["x-hub-signature-256"]'],
    },
    // Les logs automatiques de Fastify incluent l'URL complète, donc le verify token de Meta
    // (GET /webhook?hub.verify_token=…) : on les coupe et on loggue nous-mêmes le strict nécessaire.
    logController: new LogController({ disableRequestLogging: true }),
    // « /webhook/ » et « /webhook » doivent marcher tous les deux.
    routerOptions: { ignoreTrailingSlash: true },
  });

  // Toute requête sur une adresse inconnue est logguée (sans la partie « ?… », qui peut contenir un token) :
  // indispensable pour comprendre une URL mal recopiée dans la console Meta.
  app.setNotFoundHandler(async (req, reply) => {
    // /b/<code> et /r/<code> sont des liens secrets : jamais dans les logs.
    const path = req.url.split('?')[0]!.replace(/\/(b|r)\/.*/i, '/$1/…');
    app.log.warn({ method: req.method, path }, 'Adresse inconnue (404)');
    return reply.code(404).send('Not Found');
  });

  const clock = deps.now ?? systemClock;
  const policy: Policy = { ...DEFAULT_POLICY, ...deps.policy };
  const formGuard = deps.flowPrivateKey ? createFormGuard(clock) : undefined;
  const handlerDeps: HandlerDeps = {
    db: deps.db,
    sender: deps.sender,
    log: app.log,
    policy,
    publicBaseUrl: deps.publicBaseUrl,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.maxBotMessagesPerBooking ? { maxBotMessagesPerBooking: deps.maxBotMessagesPerBooking } : {}),
    ...(deps.maxBotMessagesPerBookingForm ? { maxBotMessagesPerBookingForm: deps.maxBotMessagesPerBookingForm } : {}),
    ...(formGuard ? { formGuard } : {}),
  };

  // File de tâches : le worker tourne dans ce même service (démarré par server.ts).
  const worker = createWorker({
    db: deps.db,
    clock,
    log: app.log,
    handlers: {
      ...reminderHandlers({ db: deps.db, sender: deps.sender, clock, policy, log: app.log }),
      [FREED_SLOT_JOB]: freedSlotHandler({ db: deps.db, sender: deps.sender, clock, policy, log: app.log }),
      [OFFER_EXPIRE_JOB]: offerExpireHandler({ db: deps.db, clock }),
      [ENTRY_EXPIRE_JOB]: entryExpireHandler(deps.db),
      [DELAY_ALERT_JOB]: delayAlertHandler({ db: deps.db, sender: deps.sender, clock, log: app.log, publicBaseUrl: deps.publicBaseUrl }),
      ...clientLateHandlers({ db: deps.db, sender: deps.sender, clock, log: app.log }),
      [IMPREVU_JOB]: imprevuHandler({ db: deps.db, sender: deps.sender, clock, log: app.log }),
      [BARBER_CHANGE_JOB]: barberChangeHandler({ db: deps.db, sender: deps.sender, clock, log: app.log }),
      [CHECKIN_JOB]: checkinHandler({ db: deps.db, sender: deps.sender, clock, policy, log: app.log }),
      ...privacyHandlers({ db: deps.db, sender: deps.sender, clock, log: app.log }),
      ...summaryHandlers({ db: deps.db, sender: deps.sender, clock, policy, log: app.log }),
      [FORM_DONE_JOB]: formDoneHandler({ db: deps.db, sender: deps.sender, clock, log: app.log, publicBaseUrl: deps.publicBaseUrl }),
      [FORM_REFUSED_JOB]: formRefusedHandler(handlerDeps),
      ...deps.jobHandlers,
      [WEBHOOK_JOB]: webhookJobHandler(handlerDeps),
    },
    ...(deps.workerPollMs ? { pollMs: deps.workerPollMs } : {}),
  });

  app.get('/health', async () => ({ status: 'ok' }));

  // Interrogée par un service extérieur, qui prévient par e-mail. Publique : elle ne dit rien d'autre.
  app.get('/surveillance', async (_req, reply) => {
    const alerts = await findAlerts({ db: deps.db, now: clock(), checkMeta: deps.checkMeta, slowForm: formGuard?.isSlow() ?? false });
    if (alerts.length > 0) app.log.error({ alerts }, 'Surveillance : erreur');
    return reply
      .code(alerts.length > 0 ? 503 : 200)
      .header('cache-control', 'no-store')
      .type('text/plain; charset=utf-8')
      .send(alerts.length > 0 ? 'erreur' : 'ok');
  });

  // Vérification de l'URL du webhook par Meta (une seule fois, à la configuration).
  app.get('/webhook', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const mode = q['hub.mode'];
    const token = q['hub.verify_token'] ?? '';
    const challenge = q['hub.challenge'];
    if (mode === 'subscribe' && challenge && safeEqual(token, deps.whatsappVerifyToken)) {
      app.log.info('Webhook vérifié par Meta');
      return reply.code(200).type('text/plain').send(challenge);
    }
    app.log.warn('Vérification du webhook refusée (mauvais verify token ?)');
    return reply.code(403).send('Forbidden');
  });

  // Les événements. Sous-contexte pour garder le corps BRUT (nécessaire pour la signature).
  app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => {
      done(null, body);
    });

    scope.post('/webhook', async (req, reply) => {
      const raw = req.body;
      if (!Buffer.isBuffer(raw)) return reply.code(400).send('Bad Request');

      const signature = req.headers['x-hub-signature-256'];
      if (!isValidSignature(raw, typeof signature === 'string' ? signature : undefined, deps.metaAppSecret)) {
        app.log.warn('Webhook rejeté : signature invalide');
        return reply.code(401).send('Invalid signature');
      }

      let payload: unknown;
      try {
        payload = JSON.parse(raw.toString('utf8'));
      } catch {
        return reply.code(400).send('Invalid JSON');
      }

      // Les événements sont ENREGISTRÉS dans la file de tâches avant la réponse à Meta : si le
      // serveur redémarre, le worker les reprend. Si la base ne répond pas, on renvoie 500 et Meta
      // renverra le webhook plus tard.
      try {
        for (const event of parseWebhook(payload)) await enqueueWebhookEvent(deps.db, event, clock);
      } catch (err) {
        app.log.error({ err: err instanceof Error ? err.message : String(err) }, 'Impossible d’enregistrer le webhook');
        return reply.code(500).send('Retry later');
      }
      void reply.code(200).send('EVENT_RECEIVED');
      worker.wake();
      return reply;
    });
  });

  // Formulaire de réservation : WhatsApp demande chaque écran ici (corps brut, comme le webhook).
  const { flowPrivateKey } = deps;
  if (flowPrivateKey) {
    const form = createBookingForm({ db: deps.db, clock, policy, wake: () => worker.wake() });
    app.register(async (scope) =>
      registerFlowEndpoint(scope, {
        path: FORM_PATH,
        privateKey: flowPrivateKey,
        appSecret: deps.metaAppSecret,
        answer: (request) => form.answer(request),
        expiredMessage: fr.formulaire.expire,
        onMesure: (m) => {
          // Une demande qui ne vient pas de Meta ne dit rien de notre vitesse.
          if (m.http !== 432 && m.http !== 421) formGuard?.record(m);
          if (m.ms >= SLOW_MS) app.log.warn({ etape: m.etape, ms: Math.round(m.ms) }, 'Formulaire : réponse lente');
          else app.log.debug({ etape: m.etape, ms: Math.round(m.ms), http: m.http }, 'Formulaire');
        },
        onClientError: (error) => app.log.error({ error: error.slice(0, 200) }, 'Formulaire : erreur vue par le téléphone'),
      }),
    );
  }

  // Écran barber (pages web). Sous-contexte : il a son propre lecteur de formulaires.
  app.register(webRoutes, {
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    publicBaseUrl: deps.publicBaseUrl,
    secureCookies: deps.secureCookies ?? false,
    now: deps.now ?? (() => new Date()),
    policy,
  });

  // Manifest et icône de l'app installée sur l'écran d'accueil (publics, sans donnée).
  app.register(appFileRoutes);

  // Page publique d'un RDV (retard du barber), ouverte par son lien secret.
  app.register(publicRoutes, { db: deps.db, now: deps.now ?? (() => new Date()) });

  return Object.assign(app, {
    worker,
    /** Traite toutes les tâches dues, sans attendre la boucle du worker (tests). */
    async drainBackground(): Promise<void> {
      await worker.runUntilIdle();
    },
  });
}

export type App = ReturnType<typeof buildApp>;
