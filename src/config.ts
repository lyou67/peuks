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
  const config: Config = {
    port: Number(env.PORT ?? 3000),
    logLevel: env.LOG_LEVEL ?? 'info',
    isProduction: env.NODE_ENV === 'production',
    databaseUrl: required(env, 'DATABASE_URL', missing),
    graphApiVersion: required(env, 'GRAPH_API_VERSION', missing),
    whatsappAccessToken: required(env, 'WHATSAPP_ACCESS_TOKEN', missing),
    metaAppSecret: required(env, 'META_APP_SECRET', missing),
    whatsappVerifyToken: required(env, 'WHATSAPP_VERIFY_TOKEN', missing),
  };
  if (missing.length > 0) {
    throw new Error(`Variables d'environnement manquantes : ${missing.join(', ')} (voir .env.example)`);
  }
  if (!/^v\d+\.\d+$/.test(config.graphApiVersion)) {
    throw new Error(`GRAPH_API_VERSION doit ressembler à "v27.0" (reçu : "${config.graphApiVersion}")`);
  }
  if (!Number.isInteger(config.port) || config.port <= 0) {
    throw new Error(`PORT invalide : "${env.PORT}"`);
  }
  return config;
}
