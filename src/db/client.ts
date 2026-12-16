import { drizzle } from 'drizzle-orm/postgres-js';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import postgres from 'postgres';
import * as schema from './schema.js';

/** Type commun à la vraie base (postgres.js) et à la base de test en mémoire (PGlite). */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

/**
 * Réglages de la connexion à Supabase via le pooler en mode « transaction » (port 6543).
 * - `prepare: false` : ce mode ne supporte pas les requêtes préparées.
 * - `max_pipeline: 1` : jamais deux requêtes en même temps sur une même connexion (elles attendent
 *   une connexion libre). Par défaut postgres.js les empile, et le pooler « transaction » peut alors
 *   envoyer la suite d'une requête à un autre serveur : la requête ne finit jamais, la page charge
 *   sans fin et la connexion est perdue jusqu'au redémarrage. Reproduit sur Supabase le 16/12/2026.
 */
export const POOL_OPTIONS = {
  prepare: false,
  max: 5,
  max_pipeline: 1,
  idle_timeout: 20,
  connect_timeout: 10,
};

export function createDb(databaseUrl: string): { db: Db; close: () => Promise<void> } {
  const client = postgres(databaseUrl, POOL_OPTIONS);
  const db = drizzle({ client, schema });
  return { db, close: () => client.end({ timeout: 5 }) };
}
