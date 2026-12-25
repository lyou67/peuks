/**
 * Point d'entrée : lit la config, se connecte à la base, démarre le serveur.
 * Local : npm run dev   |   Railway : npm run build puis npm start
 */
import { buildApp } from './app.js';
import { loadDotEnv, readConfig } from './config.js';
import { createDb } from './db/client.js';
import { planCheckinTick } from './delays/checkin.js';
import { startPurge } from './privacy/jobs.js';
import { createMetaCheck } from './monitoring/surveillance.js';
import { createDryRunGraphApi } from './whatsapp/dry-run.js';
import { createGraphApi } from './whatsapp/graph-api.js';
import { systemClock } from './clock.js';
import { planSummaryTick } from './summary/job.js';
import { createSender } from './whatsapp/sender.js';
import { recordLastMessage } from './whatsapp/simulation.js';

loadDotEnv();
const config = readConfig();
const { db, close } = createDb(config.databaseUrl);
// En simulation, on note les options du dernier message de chaque client dans .simulation/
// (relues par `npm run simulate -- choix N`). Jamais en envoi réel.
function noteLastMessage(to: string, payload: Record<string, unknown>, phoneNumberId: string): void {
  try {
    recordLastMessage(to, payload, undefined, phoneNumberId);
  } catch (err) {
    console.error('Impossible d’écrire .simulation/ :', err instanceof Error ? err.message : err);
  }
}
const api = config.whatsappDryRun
  ? createDryRunGraphApi(undefined, noteLastMessage)
  : createGraphApi({ version: config.graphApiVersion, accessToken: config.whatsappAccessToken });

// L'envoi intelligent a besoin d'un logueur : on lui passe celui de l'app une fois créée.
const senderLog = {
  info: (obj: object, msg: string) => app.log.info(obj, msg),
  error: (obj: object, msg: string) => app.log.error(obj, msg),
};
const app = buildApp({
  db,
  sender: createSender(db, api, {
    clock: systemClock,
    limits: {
      maxTemplatesPerBooking: {
        rappel: config.maxReminderTemplatesPerBooking,
        confirmation_matin: config.maxMorningTemplatesPerBooking,
        alerte_retard: config.maxDelayAlertsPerBooking,
      },
      maxOffersPerFreedSlot: config.maxOffersPerFreedSlot,
    },
    log: senderLog,
  }),
  workerPollMs: config.workerPollMs,
  policy: {
    lateCancelHours: config.lateCancelHours,
    waitlistOfferMinutes: config.waitlistOfferMinutes,
    waitlistWaveSize: config.waitlistWaveSize,
    delayGroupingSeconds: config.delayGroupingSeconds,
    delayCheckinIntervalMinutes: config.delayCheckinIntervalMinutes,
    clientLateTimeoutMinutes: config.clientLateTimeoutMinutes,
  },
  metaAppSecret: config.metaAppSecret,
  whatsappVerifyToken: config.whatsappVerifyToken,
  logLevel: config.logLevel,
  maxBotMessagesPerBooking: config.maxBotMessagesPerBooking,
  maxBotMessagesPerBookingForm: config.maxBotMessagesPerBookingForm,
  ...(config.flowPrivateKey ? { flowPrivateKey: config.flowPrivateKey } : {}),
  ...(config.sessionSecret ? { sessionSecret: config.sessionSecret } : {}),
  ...(config.publicBaseUrl ? { publicBaseUrl: config.publicBaseUrl } : {}),
  secureCookies: config.isProduction,
  ...(config.whatsappDryRun
    ? {}
    : { checkMeta: createMetaCheck({ db, version: config.graphApiVersion, accessToken: config.whatsappAccessToken, clock: systemClock }) }),
});
if (!config.sessionSecret) app.log.warn('SESSION_SECRET absent : écran barber désactivé (le bot marche).');

// Arrêt propre (redéploiement Railway) : on finit les traitements en cours avant de couper.
let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  app.log.info({ signal }, 'Arrêt en cours…');
  await app.close();
  // Le worker finit la tâche en cours ; les autres attendent en base le prochain démarrage.
  await app.worker.stop();
  await close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

try {
  // 0.0.0.0 : obligatoire sur Railway pour être joignable de l'extérieur.
  await app.listen({ port: config.port, host: '0.0.0.0' });
  app.worker.start();
  // « T'es à l'heure ? » : amorce la tâche périodique (elle se replanifie ensuite toute seule).
  await planCheckinTick(db, systemClock());
  // Bilan du dimanche : même principe.
  await planSummaryTick(db, systemClock());
  // Effacement quotidien des données arrivées au bout de leur durée.
  await startPurge(db, systemClock());
  app.log.info({ pollMs: config.workerPollMs }, 'Worker de la file de tâches démarré');
  if (config.whatsappDryRun) {
    app.log.warn('MODE SIMULATION (WHATSAPP_DRY_RUN=true) : aucun message ne part chez Meta, ils s\'affichent ici.');
  }
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
