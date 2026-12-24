/**
 * Efface les données d'un client qui le demande par un autre canal (CLAUDE.md §7). Même résultat
 * que s'il écrit SUPPRIMER au bot : RDV à venir annulés, places proposées à la liste d'attente,
 * barber prévenu, données effacées, confirmation envoyée si sa fenêtre WhatsApp est ouverte.
 *
 *   npm run client:supprimer -- --telephone "06 12 34 56 78"              montre ce qui sera fait
 *   npm run client:supprimer -- --telephone "06 12 34 56 78" --appliquer  efface (définitif)
 *
 * Écrit dans la base du `.env` (DATABASE_URL_MIGRATIONS). Les messages (offres, barber,
 * confirmation) partent du serveur, qui doit tourner. Aucun prénom n'est affiché.
 */
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { parseArgs } from 'node:util';
import { parsePersonalPhone } from '../src/agenda/settings.js';
import { loadDotEnv } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { quand } from '../src/messages/fr.js';
import { eraseClient } from '../src/privacy/erase.js';

loadDotEnv();

const { values } = parseArgs({ options: { telephone: { type: 'string' }, appliquer: { type: 'boolean', default: false } } });
const phone = parsePersonalPhone(values.telephone ?? '');
const dbUrl = process.env.DATABASE_URL_MIGRATIONS?.trim() || process.env.DATABASE_URL?.trim();
if (!phone.ok || !phone.value) {
  console.error('Usage : npm run client:supprimer -- --telephone "06 12 34 56 78" [--appliquer]');
  process.exit(1);
}
if (!dbUrl) {
  console.error('DATABASE_URL_MIGRATIONS manquante (voir .env.example).');
  process.exit(1);
}
const client = postgres(dbUrl, { max: 1, prepare: false });
const db = drizzle({ client, schema }) as unknown as Db;

try {
  const r = await eraseClient(db, { waId: phone.value, now: new Date(), apply: values.appliquer, confirmByJob: true });
  console.log(`Fiches client : ${r.clients}. RDV rendus anonymes : ${r.appointments}. RDV à venir annulés : ${r.cancelled.length}.`);
  for (const a of r.cancelled) console.log(`  annulé : ${quand(a.startsAt)} avec ${a.barberName}`);
  if (!values.appliquer) console.log("Rien n'est effacé. Relance avec --appliquer pour effacer (définitif).");
  else if (r.clients + r.appointments === 0) console.log('Aucune donnée pour ce numéro.');
  else {
    console.log('Effacé.');
    console.log(
      r.confirmation === 'planifiee'
        ? 'La confirmation part sur WhatsApp.'
        : 'Fenêtre WhatsApp fermée : confirme-lui toi-même, par le canal de sa demande.',
    );
  }
} finally {
  await client.end();
}
