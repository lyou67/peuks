/**
 * Ce que le bot ne comprend pas : npm run incompris
 *
 * Lit la base du `.env`. N'écrit rien, n'envoie rien. Aucun nom ni numéro affiché.
 */
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { loadDotEnv } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { misunderstoodReport, type Share } from '../src/incompris/report.js';

loadDotEnv();

const dbUrl = process.env.DATABASE_URL?.trim() || process.env.DATABASE_URL_MIGRATIONS?.trim();
if (!dbUrl) {
  console.error('DATABASE_URL manquante (voir .env.example).');
  process.exit(1);
}
const client = postgres(dbUrl, { max: 1, prepare: false, max_pipeline: 1 });
const db = drizzle({ client, schema }) as unknown as Db;

const percent = (n: number, of: number) => (of === 0 ? '—' : `${Math.round((n / of) * 100)} % (${n}/${of})`);
const abandon = (s: Share) => percent(s.abandoned, s.of);
const day = (date: string) => date.split('-').reverse().slice(0, 2).join('/');

try {
  const report = await misunderstoodReport(db, new Date());
  if (report.weeks.length === 0) console.log('Aucune conversation sur les 60 derniers jours.');
  for (const w of report.weeks) {
    console.log(`\nSemaine du ${day(w.week)}`);
    console.log(`  messages non compris : ${w.messages}`);
    console.log(`  conversations concernées : ${percent(w.withMisunderstood, w.conversations)}`);
    console.log(`  abandon dans ces conversations : ${abandon(w.abandon)}`);
    console.log(`  abandon dans les autres : ${abandon(w.abandonOthers)}`);
  }
  if (report.last.length > 0) console.log(`\nLes ${report.last.length} derniers messages (le plus récent d'abord)`);
  for (const m of report.last) {
    const when = m.at.toLocaleString('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    console.log(`  ${when}  ${m.type}  étape ${m.step}  ${m.booked ? 'a réservé' : 'pas de RDV'}${m.body ? `  « ${m.body.replace(/\s+/g, ' ')} »` : ''}`);
  }
} finally {
  await client.end({ timeout: 5 });
}
