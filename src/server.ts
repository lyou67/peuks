/**
 * Point d'entrée : lit la config, se connecte à la base, démarre le serveur.
 * Local : npm run dev   |   Railway : npm run build puis npm start
 */
import { buildApp } from './app.js';
import { loadDotEnv, readConfig } from './config.js';
import { createDb } from './db/client.js';
import { createDryRunGraphApi } from './whatsapp/dry-run.js';
import { createGraphApi } from './whatsapp/graph-api.js';
import { createSender } from './whatsapp/sender.js';

loadDotEnv();
const config = readConfig();
const { db, close } = createDb(config.databaseUrl);
const api = config.whatsappDryRun
  ? createDryRunGraphApi()
  : createGraphApi({ version: config.graphApiVersion, accessToken: config.whatsappAccessToken });

const app = buildApp({
  db,
  sender: createSender(db, api),
  metaAppSecret: config.metaAppSecret,
  whatsappVerifyToken: config.whatsappVerifyToken,
  logLevel: config.logLevel,
});

// Arrêt propre (redéploiement Railway) : on finit les traitements en cours avant de couper.
let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  app.log.info({ signal }, 'Arrêt en cours…');
  await app.close();
  await app.drainBackground();
  await close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

try {
  // 0.0.0.0 : obligatoire sur Railway pour être joignable de l'extérieur.
  await app.listen({ port: config.port, host: '0.0.0.0' });
  if (config.whatsappDryRun) {
    app.log.warn('MODE SIMULATION (WHATSAPP_DRY_RUN=true) : aucun message ne part chez Meta, ils s\'affichent ici.');
  }
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
