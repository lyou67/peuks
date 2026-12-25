import type { KeyObject } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFlowKey } from './flows/crypto.js';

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
  /** Le même plafond, avec le formulaire WhatsApp. */
  maxBotMessagesPerBookingForm: number;
  /** Clé privée du formulaire (base64, une ligne). Absente : les boutons partout. */
  flowPrivateKey: KeyObject | undefined;
  /** Clé qui signe les cookies de l'écran barber (32 caractères min.). Absente : écran désactivé. */
  sessionSecret: string | undefined;
  /** Adresse publique du serveur (ex. https://peuks-production.up.railway.app), pour les liens d'accès. */
  publicBaseUrl: string | undefined;
  /** Modèles payants au plus par RDV, PAR TYPE : 1 rappel de la veille, 1 message de 10h, 2 alertes de retard. */
  maxReminderTemplatesPerBooking: number;
  maxMorningTemplatesPerBooking: number;
  maxDelayAlertsPerBooking: number;
  /** Offres maximum par créneau libéré (liste d'attente), toutes vagues confondues (2 vagues de 3). */
  maxOffersPerFreedSlot: number;
  /** Une annulation du client à moins de N heures du RDV est « tardive ». */
  lateCancelHours: number;
  /** Durée de validité d'une offre de place libérée (minutes). */
  waitlistOfferMinutes: number;
  /** Nombre de personnes qui reçoivent l'offre en même temps (par vague). */
  waitlistWaveSize: number;
  /** Retards du barber : attente avant d'envoyer les alertes, pour regrouper les clics rapprochés (secondes). */
  delayGroupingSeconds: number;
  /** « T'es à l'heure ? » : au plus une fois toutes les N minutes. */
  delayCheckinIntervalMinutes: number;
  /** Retard d'un client : sans décision du barber après N minutes, la place est gardée. */
  clientLateTimeoutMinutes: number;
  /** Attente du worker entre deux tours quand il n'y a rien à faire (ms). */
  workerPollMs: number;
  /** Tarifs Meta par catégorie, en MILLIONIÈMES d'euro (0,0283 € → 28300). Absent = non renseigné. */
  metaPrices: MetaPrices;
}

/** Tarif Meta d'un message par catégorie (micro-euros). */
export type MetaPrices = Partial<Record<'utility' | 'service' | 'marketing' | 'authentication', number>>;

const PRICE_VARS = {
  utility: 'META_PRICE_UTILITY_EUR',
  service: 'META_PRICE_SERVICE_EUR',
  marketing: 'META_PRICE_MARKETING_EUR',
  authentication: 'META_PRICE_AUTHENTICATION_EUR',
} as const;

/** « 0,0283 » ou « 0.0283 » (euros) → 28300 micro-euros, sans erreur d'arrondi. */
export function parseEuroToMicros(raw: string, name: string): number {
  const m = /^(\d+)(?:[.,](\d{1,6}))?$/.exec(raw.trim());
  if (!m) throw new Error(`${name} doit être un montant en euros, ex. 0.0283 (reçu : "${raw}")`);
  return Number(m[1]) * 1_000_000 + Number((m[2] ?? '').padEnd(6, '0'));
}

export function readMetaPrices(env: NodeJS.ProcessEnv): MetaPrices {
  const prices: MetaPrices = {};
  for (const [category, name] of Object.entries(PRICE_VARS) as [keyof MetaPrices, string][]) {
    const raw = env[name]?.trim();
    if (raw) prices[category] = parseEuroToMicros(raw, name);
  }
  return prices;
}

function readInt(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number): number {
  const raw = env[name]?.trim();
  const value = raw ? Number(raw) : fallback;
  if (!Number.isInteger(value) || value < min) throw new Error(`${name} doit être un entier ≥ ${min} (reçu : "${raw}")`);
  return value;
}

function readPrivateKey(env: NodeJS.ProcessEnv): KeyObject | undefined {
  const raw = env.FLOW_PRIVATE_KEY?.trim();
  if (!raw) return undefined;
  try {
    return readFlowKey(raw);
  } catch {
    // Jamais la valeur dans le message : c'est un secret.
    throw new Error('FLOW_PRIVATE_KEY est illisible : recopie toute la ligne du .env, sans guillemets');
  }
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
    maxBotMessagesPerBooking: readInt(env, 'MAX_BOT_MESSAGES_PER_BOOKING', 12, 3),
    maxBotMessagesPerBookingForm: readInt(env, 'MAX_BOT_MESSAGES_PER_BOOKING_FORM', 10, 3),
    flowPrivateKey: readPrivateKey(env),
    sessionSecret: env.SESSION_SECRET?.trim() || undefined,
    publicBaseUrl: env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, '') || undefined,
    maxReminderTemplatesPerBooking: readInt(env, 'MAX_REMINDER_TEMPLATES_PER_BOOKING', 1, 0),
    maxMorningTemplatesPerBooking: readInt(env, 'MAX_MORNING_TEMPLATES_PER_BOOKING', 1, 0),
    maxDelayAlertsPerBooking: readInt(env, 'MAX_DELAY_ALERTS_PER_BOOKING', 2, 0),
    maxOffersPerFreedSlot: readInt(env, 'MAX_OFFERS_PER_FREED_SLOT', 6, 1),
    lateCancelHours: readInt(env, 'LATE_CANCEL_HOURS', 3, 0),
    waitlistOfferMinutes: readInt(env, 'WAITLIST_OFFER_MINUTES', 30, 1),
    waitlistWaveSize: readInt(env, 'WAITLIST_WAVE_SIZE', 3, 1),
    delayGroupingSeconds: readInt(env, 'DELAY_GROUPING_SECONDS', 120, 0),
    delayCheckinIntervalMinutes: readInt(env, 'DELAY_CHECKIN_INTERVAL_MINUTES', 120, 1),
    clientLateTimeoutMinutes: readInt(env, 'CLIENT_LATE_TIMEOUT_MINUTES', 5, 1),
    workerPollMs: readInt(env, 'WORKER_POLL_MS', 1000, 100),
    metaPrices: readMetaPrices(env),
  };
  if (missing.length > 0) {
    throw new Error(`Variables d'environnement manquantes : ${missing.join(', ')} (voir .env.example)`);
  }
  if (!/^v\d+\.\d+$/.test(config.graphApiVersion)) {
    throw new Error(`GRAPH_API_VERSION doit ressembler à "v27.0" (reçu : "${config.graphApiVersion}")`);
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
