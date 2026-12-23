/**
 * Met « Salon de test » au format des accès : Yanis gérant qui coupe, Karim salarié.
 *
 *   npm run salon:test-acces                  montre ce qui changerait, n'écrit RIEN
 *   npm run salon:test-acces -- --appliquer   écrit dans la base du `.env`
 *
 * À lancer après la migration 0011.
 */
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { parseArgs } from 'node:util';
import { loadDotEnv } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { planTestSalon } from '../src/db/test-salon.js';

loadDotEnv();

const { values } = parseArgs({ options: { appliquer: { type: 'boolean', default: false } } });

const dbUrl = process.env.DATABASE_URL_MIGRATIONS?.trim() || process.env.DATABASE_URL?.trim();
if (!dbUrl) {
  console.error('DATABASE_URL_MIGRATIONS manquante (voir .env.example).');
  process.exit(1);
}
const client = postgres(dbUrl, { max: 1, prepare: false });
const db = drizzle({ client, schema }) as unknown as Db;

try {
  const plan = await planTestSalon(db, { now: new Date() });
  console.log(plan.changes.length ? 'Changements :' : 'Rien à changer.');
  for (const c of plan.changes) console.log(`  • ${c}`);
  console.log('À savoir :');
  for (const n of plan.notes) console.log(`  • ${n}`);
  if (!values.appliquer) console.log('\nRien n’a été écrit. Pour appliquer : npm run salon:test-acces -- --appliquer');
  else {
    await plan.apply();
    console.log('\n✓ Appliqué.');
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await client.end();
}
