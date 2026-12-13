import { existsSync } from 'node:fs';

/**
 * Configuration lue UNIQUEMENT dans les variables d'environnement.
 * En local, elles viennent du fichier .env (jamais commité). Sur Railway, de l'onglet Variables.
 */
export interface Config {
  port: number;
  logLevel: string;
  isProduction: boolean;
  databaseUrl: string;
  graphApiVersion: string;
  whatsappAccessToken: string;
  metaAppSecret: string;
  whatsappVerifyToken: string;
  /** Mode simulation : les messages sortants sont affichés dans le terminal au lieu d'être envoyés à Meta. */
  whatsappDryRun: boolean;
  /** Plafond de messages envoyés par le bot pour un même RDV (au-delà : on passe la main au barber). */
  maxBotMessagesPerBooking: number;
  /** Clé qui signe les cookies de l'écran barber (32 caractères min.). Absente : écran désactivé. */
  sessionSecret: string | undefined;
  /** Adresse publique du serveur (ex. https://peuks-production.up.railway.app), pour les liens d'accès. */
  publicBaseUrl: string | undefined;
}

function readBoolean(env: NodeJS.ProcessEnv, name: string): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === '' || raw === 'false') return false;
  if (raw === 'true') return true;
  throw new Error(`${name} doit valoir true ou false (reçu : "${env[name]}")`);
}

/** Charge .env s'il existe (en local). Sans effet sur Railway où il n'y a pas de fichier .env. */
export function loadDotEnv(): void {
  if (existsSync('.env')) process.loadEnvFile('.env');
}

function required(env: NodeJS.ProcessEnv, name: string, missing: string[]): string {
  const value = env[name]?.trim();
  if (!value) {
    missing.push(name);
    return '';
  }
  return value;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const missing: string[] = [];
  const whatsappDryRun = readBoolean(env, 'WHATSAPP_DRY_RUN');
  const config: Config = {
    port: Number(env.PORT ?? 3000),
    logLevel: env.LOG_LEVEL ?? 'info',
    isProduction: env.NODE_ENV === 'production',
    databaseUrl: required(env, 'DATABASE_URL', missing),
    graphApiVersion: required(env, 'GRAPH_API_VERSION', missing),
    // En simulation on n'appelle pas Meta : le token n'est pas indispensable.
    whatsappAccessToken: whatsappDryRun ? (env.WHATSAPP_ACCESS_TOKEN?.trim() ?? '') : required(env, 'WHATSAPP_ACCESS_TOKEN', missing),
    metaAppSecret: required(env, 'META_APP_SECRET', missing),
    whatsappVerifyToken: required(env, 'WHATSAPP_VERIFY_TOKEN', missing),
    whatsappDryRun,
    maxBotMessagesPerBooking: Number(env.MAX_BOT_MESSAGES_PER_BOOKING?.trim() || 15),
    sessionSecret: env.SESSION_SECRET?.trim() || undefined,
    publicBaseUrl: env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, '') || undefined,
  };
  if (missing.length > 0) {
    throw new Error(`Variables d'environnement manquantes : ${missing.join(', ')} (voir .env.example)`);
  }
  if (!/^v\d+\.\d+$/.test(config.graphApiVersion)) {
    throw new Error(`GRAPH_API_VERSION doit ressembler à "v27.0" (reçu : "${config.graphApiVersion}")`);
  }
  if (!Number.isInteger(config.maxBotMessagesPerBooking) || config.maxBotMessagesPerBooking < 3) {
    throw new Error(`MAX_BOT_MESSAGES_PER_BOOKING doit être un entier ≥ 3 (reçu : "${env.MAX_BOT_MESSAGES_PER_BOOKING}")`);
  }
  if (config.sessionSecret !== undefined && config.sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET doit faire au moins 32 caractères');
  }
  if (config.publicBaseUrl !== undefined && !/^https?:\/\/[^\s/]+$/.test(config.publicBaseUrl)) {
    throw new Error(`PUBLIC_BASE_URL doit ressembler à "https://mon-app.up.railway.app" (reçu : "${config.publicBaseUrl}")`);
  }
  if (!Number.isInteger(config.port) || config.port <= 0) {
    throw new Error(`PORT invalide : "${env.PORT}"`);
  }
  return config;
}
