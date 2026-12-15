/**
 * Modèles WhatsApp de Peuks chez Meta.
 *
 *   npm run meta:templates -- verifier     contrôle les textes SANS rien envoyer (aucun réseau)
 *   npm run meta:templates -- soumettre    soumet à Meta ceux qui n'existent pas encore
 *   npm run meta:templates -- statut       affiche le statut de chacun (approuvé, en attente, refusé…)
 *
 * Variables du .env : WHATSAPP_ACCESS_TOKEN (token permanent de l'utilisateur système, avec la
 * permission whatsapp_business_management), GRAPH_API_VERSION, WHATSAPP_WABA_ID (ou --waba-id).
 *
 * Si Meta classe un modèle en MARKETING au lieu de UTILITY, le script le signale en rouge : on ne
 * l'utilise pas, on corrige le texte (ou on demande une revue dans Business Support Home).
 * Les textes sont dans src/messages/fr.ts (`modeles`).
 */
import { parseArgs } from 'node:util';
import { loadDotEnv } from '../src/config.js';
import { createTemplateApi, findRemote, isRecategorized, TemplateApiError } from '../src/whatsapp/template-api.js';
import { creationPayload, templateProblems, TEMPLATES } from '../src/whatsapp/templates.js';

loadDotEnv();

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'waba-id': { type: 'string' }, json: { type: 'boolean', default: false } },
});

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

const command = positionals[0];
if (command !== 'verifier' && command !== 'soumettre' && command !== 'statut') {
  stop('Usage : npm run meta:templates -- verifier | soumettre | statut');
}

const all = Object.values(TEMPLATES);

// 1. Contrôle local (verifier et soumettre ; « statut » lit seulement l'état chez Meta).
let bad = 0;
for (const t of command === 'statut' ? [] : all) {
  const problems = templateProblems(t);
  if (problems.length > 0) {
    bad++;
    console.log(`✗ ${t.name} : ${problems.join(' ; ')}`);
  } else if (command === 'verifier') {
    console.log(`✓ ${t.name}\n    ${t.body}${t.buttons.length ? `\n    [${t.buttons.join('] [')}]` : ''}`);
    if (values.json) console.log(JSON.stringify(creationPayload(t), null, 2));
  }
}
if (bad > 0) stop(`\n${bad} modèle(s) à corriger dans src/messages/fr.ts avant de les soumettre.`);
if (command === 'verifier') {
  console.log(`\n${all.length} modèles prêts. Rien n'a été envoyé à Meta.`);
  process.exit(0);
}

const accessToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
const version = process.env.GRAPH_API_VERSION?.trim();
const wabaId = values['waba-id']?.trim() || process.env.WHATSAPP_WABA_ID?.trim();
if (!accessToken) stop('WHATSAPP_ACCESS_TOKEN est vide dans .env.');
if (!version) stop('GRAPH_API_VERSION est vide dans .env.');
if (!wabaId) stop('WHATSAPP_WABA_ID est vide dans .env (ou passe --waba-id 123…).');

const api = createTemplateApi({ version, accessToken, wabaId });

function explain(err: unknown): string {
  if (err instanceof TemplateApiError) return `Meta refuse (HTTP ${err.httpStatus}${err.code ? `, code ${err.code}` : ''}) : ${err.message}`;
  return `Impossible de joindre Meta : ${err instanceof Error ? err.message : String(err)}`;
}

const ALERTE = (name: string, category: string) =>
  `\x1b[31m⚠️  ${name} est classé ${category} par Meta (UTILITY attendu). NE PAS L'UTILISER : préviens le porteur du projet.\x1b[0m`;

try {
  const remote = await api.list();

  if (command === 'soumettre') {
    for (const t of all) {
      const existing = findRemote(remote, t);
      if (existing) {
        console.log(`= ${t.name} existe déjà chez Meta (${existing.status}, ${existing.category}) : pas resoumis.`);
        if (isRecategorized(existing.category)) console.log(ALERTE(t.name, existing.category));
        continue;
      }
      try {
        const created = await api.create(t);
        console.log(`+ ${t.name} soumis : ${created.status}, ${created.category} (id ${created.id})`);
        if (isRecategorized(created.category)) console.log(ALERTE(t.name, created.category));
      } catch (err) {
        console.log(`✗ ${t.name} : ${explain(err)}`);
      }
    }
    console.log('\nLa validation prend de quelques minutes à 48 h. Relance : npm run meta:templates -- statut');
  } else {
    let pending = 0;
    let submitted = 0;
    for (const t of all) {
      const r = findRemote(remote, t);
      if (!r) {
        console.log(`· ${t.name.padEnd(26)} pas encore soumis`);
        continue;
      }
      submitted++;
      if (r.status !== 'APPROVED') pending++;
      const reason = r.rejectedReason && r.rejectedReason !== 'NONE' ? ` — motif : ${r.rejectedReason}` : '';
      console.log(`· ${t.name.padEnd(26)} ${r.status.padEnd(10)} ${r.category}${reason}`);
      if (isRecategorized(r.category)) console.log(ALERTE(t.name, r.category));
    }
    if (submitted === 0) console.log('\nAucun modèle soumis pour l’instant.');
    else console.log(pending === 0 ? `\nLes ${submitted} modèles soumis sont approuvés.` : `\n${pending} modèle(s) sur ${submitted} pas (encore) approuvé(s).`);
  }
} catch (err) {
  stop(explain(err));
}
