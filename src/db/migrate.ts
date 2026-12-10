/**
 * Applique les migrations du dossier ./drizzle sur la base.
 * Utilise DATABASE_URL_MIGRATIONS : pooler Supabase en mode « session » (port 5432) ou
 * connexion directe. Jamais le pooler « transaction » (6543).
 *
 * Usage : npm run db:migrate
 */
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { loadDotEnv } from '../config.js';

loadDotEnv();

const url = process.env.DATABASE_URL_MIGRATIONS?.trim();
if (!url) {
  console.error('DATABASE_URL_MIGRATIONS manquante (voir .env.example).');
  process.exit(1);
}
if (/:6543\//.test(url)) {
  console.error('DATABASE_URL_MIGRATIONS pointe sur le pooler "transaction" (port 6543). Utilise le pooler "session" (5432).');
  process.exit(1);
}

const client = postgres(url, { max: 1, onnotice: () => {} });
try {
  await migrate(drizzle({ client }), { migrationsFolder: './drizzle' });
  console.log('Migrations appliquées.');
} catch (err) {
  console.error('Échec des migrations :', err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await client.end();
}
