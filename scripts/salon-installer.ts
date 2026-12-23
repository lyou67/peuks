/**
 * Installe un salon à partir d'un fichier (voir salons/exemple.json).
 *
 *   npm run salon:installer -- salons/chez-nadir.json               à blanc : montre ce qui changerait
 *   npm run salon:installer -- salons/chez-nadir.json --appliquer   écrit, puis affiche les liens
 *
 * Relançable : n'ajoute que ce qui manque et liste les différences avec la base. Pour écraser :
 *   --remplacer horaires     et / ou     --remplacer prix
 * La liste des remplacements est affichée, puis il faut écrire « oui ».
 *
 * Écrit dans la base du `.env` (DATABASE_URL_MIGRATIONS). Les liens (PUBLIC_BASE_URL ou --url) ne
 * sont affichés qu'ici, une seule fois : rien n'est loggué.
 */
import { drizzle } from 'drizzle-orm/postgres-js';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import postgres from 'postgres';
import { loadDotEnv } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { parseInstallConfig } from '../src/setup/config.js';
import { installSalon, type InstallReport } from '../src/setup/install.js';
import { linkUrl } from '../src/web/access.js';

loadDotEnv();

const USAGE = 'Usage : npm run salon:installer -- salons/<fichier>.json [--appliquer] [--remplacer horaires] [--remplacer prix] [--url https://…]';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    appliquer: { type: 'boolean', default: false },
    remplacer: { type: 'string', multiple: true, default: [] },
    url: { type: 'string' },
  },
});

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

const file = positionals[0] ?? stop(USAGE);
const unknown = values.remplacer.filter((v) => v !== 'horaires' && v !== 'prix');
if (unknown.length > 0) stop(`--remplacer accepte « horaires » ou « prix », pas « ${unknown.join(', ')} ».`);

let raw: unknown;
try {
  raw = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
} catch (err) {
  stop(`Fichier illisible : ${err instanceof Error ? err.message : String(err)}`);
}
const parsed = parseInstallConfig(raw);
if (!parsed.ok) stop(`Le fichier a des erreurs, rien n'a été écrit :\n  - ${parsed.errors.join('\n  - ')}`);

const dbUrl = process.env.DATABASE_URL_MIGRATIONS?.trim() || process.env.DATABASE_URL?.trim();
if (!dbUrl) stop('DATABASE_URL_MIGRATIONS manquante (voir .env.example).');
const base = values.url?.trim() || process.env.PUBLIC_BASE_URL?.trim();
if (values.appliquer && !base) stop('PUBLIC_BASE_URL manquante (ou --url) : sans elle, pas de liens d’accès.');

const client = postgres(dbUrl, { max: 1, prepare: false });
const db = drizzle({ client, schema }) as unknown as Db;

function section(title: string, lines: string[]) {
  if (lines.length > 0) console.log(`\n${title}\n  - ${lines.join('\n  - ')}`);
}

function show(r: InstallReport, applied: boolean) {
  section(applied ? 'Ajouté' : 'À ajouter', r.added);
  section(applied ? 'Remplacé' : 'À remplacer', r.replaced);
  section('Différences (la base est gardée)', r.differences);
  section('À vérifier', r.warnings);
  if (r.added.length + r.replaced.length === 0) console.log('\nRien à ajouter.');
}

const options = {
  replaceHours: values.remplacer.includes('horaires'),
  replacePrices: values.remplacer.includes('prix'),
  now: new Date(),
};

try {
  const preview = await installSalon(db, parsed.config, { ...options, apply: false });
  if (!values.appliquer) {
    show(preview, false);
    section('Recevraient un lien', preview.links.map((l) => l.who));
    console.log("\nÀ blanc : rien n'a été écrit. Relance avec --appliquer.");
  } else {
    if (preview.replaced.length > 0) {
      section('Ces valeurs vont être ÉCRASÉES', preview.replaced);
      const ask = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await ask.question('\nÉcris « oui » pour confirmer : ').catch(() => '');
      ask.close();
      if (answer.trim().toLowerCase() !== 'oui') stop("Annulé : rien n'a été écrit.");
    }
    const done = await installSalon(db, parsed.config, { ...options, apply: true });
    show(done, true);
    section('Ont déjà un lien (npm run access:link pour en refaire un)', done.alreadyLinked);
    if (done.links.length > 0) {
      console.log('\nLiens d’accès — affichés une seule fois, envoie à chacun le sien :');
      for (const l of done.links) console.log(`  ${l.who} : ${linkUrl(base!, l.token!)}`);
      if (/localhost|127\.0\.0\.1/.test(base!)) console.log('\nAttention : ces liens pointent vers cet ordinateur (PUBLIC_BASE_URL). Donne --url avec l’adresse en ligne.');
    }
  }
} finally {
  await client.end();
}
