/**
 * Le détail de ce que /surveillance résume en « erreur » : npm run alertes
 *
 * Lit la base du `.env` (et vérifie le token Meta s'il y en a un). N'écrit rien, n'envoie rien.
 */
import { drizzle } from 'drizzle-orm/postgres-js';
import { and, desc, eq, gte } from 'drizzle-orm';
import postgres from 'postgres';
import { loadDotEnv } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { createMetaCheck, findAlerts, scrub } from '../src/monitoring/surveillance.js';

loadDotEnv();

const dbUrl = process.env.DATABASE_URL?.trim() || process.env.DATABASE_URL_MIGRATIONS?.trim();
if (!dbUrl) {
  console.error('DATABASE_URL manquante (voir .env.example).');
  process.exit(1);
}
const client = postgres(dbUrl, { max: 1, prepare: false, max_pipeline: 1, connect_timeout: 8 });
const db = drizzle({ client, schema }) as unknown as Db;
const when = (d: Date | null) => (d ? d.toLocaleString('fr-FR', { timeZone: 'Europe/Paris' }) : '?');

try {
  const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const version = process.env.GRAPH_API_VERSION?.trim();
  const now = new Date();
  const alerts = await findAlerts({
    db,
    now,
    ...(token && version ? { checkMeta: createMetaCheck({ db, version, accessToken: token, clock: () => new Date() }) } : {}),
  });
  console.log(alerts.length === 0 ? 'Aucune alerte en ce moment.' : `En ce moment (${alerts.length}) :`);
  for (const a of alerts) console.log(`  [${a.kind}] ${a.detail}`);
  if (alerts.some((a) => a.kind === 'base')) process.exitCode = 1;
  else {
    const day = new Date(now.getTime() - 24 * 60 * 60_000);
    const failed = await db
      .select({ type: schema.jobs.type, at: schema.jobs.finishedAt, error: schema.jobs.lastError })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.status, 'echec'), gte(schema.jobs.finishedAt, day)))
      .orderBy(desc(schema.jobs.finishedAt));
    console.log(`\nTâches abandonnées sur 24 h : ${failed.length}`);
    for (const j of failed) console.log(`  ${when(j.at)}  ${j.type}  ${scrub(j.error ?? '')}`);
    const refused = await db
      .select({ key: schema.outboundMessages.messageKey, code: schema.outboundMessages.errorCode, at: schema.outboundMessages.statusUpdatedAt })
      .from(schema.outboundMessages)
      .where(and(eq(schema.outboundMessages.status, 'failed'), gte(schema.outboundMessages.statusUpdatedAt, day)))
      .orderBy(desc(schema.outboundMessages.statusUpdatedAt))
      .limit(50);
    console.log(`\nEnvois refusés sur 24 h (50 au plus) : ${refused.length}`);
    for (const m of refused) console.log(`  ${when(m.at)}  ${m.key}  code ${m.code ?? '?'}`);
  }
} finally {
  await client.end({ timeout: 5 });
}
