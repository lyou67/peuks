/**
 * Vérifie sur la VRAIE base (Supabase) que deux workers ne prennent jamais la même tâche
 * (SELECT … FOR UPDATE SKIP LOCKED). Les tests automatiques tournent sur PGlite, une base en
 * mémoire à une seule connexion : ils ne peuvent pas le prouver.
 *
 *   npm run db:check-skip-locked
 *
 * Sans risque pour les vraies données :
 * - le script crée SES PROPRES tâches de test (type « test_skip_locked », clé « test-skip-locked:<id>:… ») ;
 * - elles sont datées de l'an 2099 : le vrai worker (qui vit en 2026) ne les voit jamais comme dues ;
 *   seul ce script, avec une horloge réglée sur 2100, les prend ;
 * - il ne prend QUE ce type de tâche ;
 * - il les supprime toutes à la fin, même en cas d'erreur.
 * Nécessite la migration 0006.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, like } from 'drizzle-orm';
import postgres from 'postgres';
import { loadDotEnv } from '../src/config.js';
import { createDb } from '../src/db/client.js';
import { jobs } from '../src/db/schema.js';
import { claimDueJobs } from '../src/jobs/queue.js';

loadDotEnv();

const url = process.env.DATABASE_URL_MIGRATIONS?.trim() || process.env.DATABASE_URL?.trim();
if (!url) {
  console.error('DATABASE_URL_MIGRATIONS (ou DATABASE_URL) manquante.');
  process.exit(1);
}

const TYPE = 'test_skip_locked';
const prefix = `test-skip-locked:${randomUUID()}:`;
const COUNT = 40;
const FUTURE_RUN_AT = new Date('2099-01-01T00:00:00Z');
const FAKE_NOW = new Date('2100-01-01T00:00:00Z');

// Deux connexions séparées = deux « workers ».
const a = createDb(url);
const b = createDb(url);
const raw = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
let ok = true;

function check(cond: boolean, label: string): void {
  console.log(`${cond ? '✓' : '✗'} ${label}`);
  if (!cond) ok = false;
}

try {
  await a.db.insert(jobs).values(
    Array.from({ length: COUNT }, (_, i) => ({ type: TYPE, runAt: FUTURE_RUN_AT, dedupeKey: `${prefix}${String(i).padStart(3, '0')}` })),
  );
  console.log(`${COUNT} tâches de test créées (datées de 2099, invisibles pour le vrai worker).\n`);

  // Test 1 : une transaction verrouille 5 tâches ; l'autre worker doit prendre les 35 autres SANS attendre.
  let otherClaimed = 0;
  const started = Date.now();
  await raw.begin(async (tx) => {
    const locked = await tx`select id from jobs where dedupe_key like ${prefix + '%'} order by dedupe_key limit 5 for update`;
    const claimed = await claimDueJobs(b.db, { now: FAKE_NOW, limit: COUNT, types: [TYPE] });
    otherClaimed = claimed.length;
    check(!claimed.some((j) => locked.some((l) => l.id === j.id)), 'le 2e worker saute les 5 tâches verrouillées par le 1er');
  });
  check(otherClaimed === COUNT - 5, `il prend les ${COUNT - 5} autres (${otherClaimed})`);
  check(Date.now() - started < 5000, 'sans attendre que le 1er ait fini');

  // On remet tout « à faire » pour le test 2.
  await a.db.update(jobs).set({ status: 'a_faire', lockedAt: null, attempts: 0 }).where(like(jobs.dedupeKey, prefix + '%'));

  // Test 2 : deux workers prennent en même temps, par petits paquets, jusqu'à épuisement.
  const seen = new Map<string, number>();
  async function drain(db: typeof a.db): Promise<void> {
    for (;;) {
      const claimed = await claimDueJobs(db, { now: FAKE_NOW, limit: 3, types: [TYPE] });
      if (claimed.length === 0) return;
      for (const j of claimed) seen.set(j.id, (seen.get(j.id) ?? 0) + 1);
    }
  }
  await Promise.all([drain(a.db), drain(b.db), drain(a.db), drain(b.db)]);
  check(seen.size === COUNT, `les ${COUNT} tâches ont été prises (${seen.size})`);
  check([...seen.values()].every((n) => n === 1), 'aucune tâche prise deux fois');
} catch (err) {
  ok = false;
  console.error('Erreur :', err instanceof Error ? err.message : err);
} finally {
  const deleted = await a.db
    .delete(jobs)
    .where(and(eq(jobs.type, TYPE), like(jobs.dedupeKey, prefix + '%')))
    .returning({ id: jobs.id });
  console.log(`\n${deleted.length} tâches de test supprimées.`);
  await raw.end();
  await a.close();
  await b.close();
}
console.log(ok ? '\nSKIP LOCKED fonctionne sur cette base.' : '\nÉCHEC : voir les lignes ✗ ci-dessus.');
process.exitCode = ok ? 0 : 1;
