/**
 * Serveur HTTP Fastify : /health, GET /webhook (vérification Meta), POST /webhook (événements).
 * Construit à partir de dépendances injectées pour pouvoir être testé sans réseau ni Supabase.
 */
import Fastify, { LogController } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { handleEvent, type HandlerDeps } from './bot/handle-event.js';
import type { Db } from './db/client.js';
import { parseWebhook } from './whatsapp/parse.js';
import type { Sender } from './whatsapp/sender.js';
import { webRoutes } from './web/routes.js';
import { isValidSignature } from './whatsapp/signature.js';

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
  /** SESSION_SECRET de l'écran barber. Absent : l'écran répond « pas configuré », le bot marche. */
  sessionSecret?: string;
  /** PUBLIC_BASE_URL : adresse publique, pour fabriquer les liens d'accès. */
  publicBaseUrl?: string;
  /** Cookies « Secure » (HTTPS seulement) : vrai en production. */
  secureCookies?: boolean;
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
    app.log.warn({ method: req.method, path: req.url.split('?')[0] }, 'Adresse inconnue (404)');
    return reply.code(404).send('Not Found');
  });

  const inflight = new Set<Promise<void>>();
  const handlerDeps: HandlerDeps = {
    db: deps.db,
    sender: deps.sender,
    log: app.log,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.maxBotMessagesPerBooking ? { maxBotMessagesPerBooking: deps.maxBotMessagesPerBooking } : {}),
  };

  function runInBackground(task: () => Promise<void>): void {
    const p = new Promise<void>((resolve) => setImmediate(resolve))
      .then(task)
      .catch((err: unknown) => {
        app.log.error({ err: err instanceof Error ? err.message : String(err) }, 'Erreur de traitement du webhook');
      })
      .finally(() => inflight.delete(p));
    inflight.add(p);
  }

  app.get('/health', async () => ({ status: 'ok' }));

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

      // Réponse immédiate à Meta, PUIS traitement en arrière-plan.
      // (Si le serveur redémarre pendant le traitement, l'événement est perdu : voir CLAUDE.md, étape 4.)
      void reply.code(200).send('EVENT_RECEIVED');

      const events = parseWebhook(payload);
      for (const event of events) {
        runInBackground(() => handleEvent(handlerDeps, event));
      }
      return reply;
    });
  });

  // Écran barber (pages web). Sous-contexte : il a son propre lecteur de formulaires.
  app.register(webRoutes, {
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    publicBaseUrl: deps.publicBaseUrl,
    secureCookies: deps.secureCookies ?? false,
    now: deps.now ?? (() => new Date()),
  });

  return Object.assign(app, {
    /** Attend la fin des traitements en arrière-plan (tests, arrêt propre du serveur). */
    async drainBackground(): Promise<void> {
      while (inflight.size > 0) await Promise.allSettled([...inflight]);
    },
  });
}

export type App = ReturnType<typeof buildApp>;
