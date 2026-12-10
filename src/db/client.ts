import { drizzle } from 'drizzle-orm/postgres-js';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import postgres from 'postgres';
import * as schema from './schema.js';

/** Type commun à la vraie base (postgres.js) et à la base de test en mémoire (PGlite). */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

/**
 * Connexion de l'application à Supabase via le pooler en mode « transaction » (port 6543).
 * Ce mode ne supporte pas les requêtes préparées : d'où `prepare: false`.
 */
export function createDb(databaseUrl: string): { db: Db; close: () => Promise<void> } {
  const client = postgres(databaseUrl, {
    prepare: false,
    max: 5,
    idle_timeout: 20,
    connect_timeout: 10,
  });
  const db = drizzle({ client, schema });
  return { db, close: () => client.end({ timeout: 5 }) };
}
