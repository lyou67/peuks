/**
 * Essai du formulaire de réservation sur le numéro de TEST de Meta (rien sur Railway, rien en base).
 * Salon, prix et horaires inventés.
 *
 *   npm run formulaire:essai                              (aperçu dans le navigateur)
 *   npm run formulaire:essai -- 33612345678 33698765432   (l'envoie aussi à ces téléphones)
 *
 * Avant un envoi : chaque téléphone écrit « Salut » au numéro de test (Meta refuse sinon).
 * Le script ouvre un tunnel, prépare le formulaire en BROUILLON chez Meta, donne un lien d'aperçu,
 * affiche le temps de chaque réponse, puis attend. Ctrl+C : bilan des temps.
 * Si Meta refuse l'envoi, l'aperçu continue de marcher.
 *
 * La clé privée est créée au premier lancement et rangée dans .env (FLOW_PRIVATE_KEY).
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { generateFlowKey, publicPem, readFlowKey } from '../src/flows/crypto.js';
import type { Mesure } from '../src/flows/endpoint.js';
import { createEssaiServer, ESSAI_PATH } from '../src/flows/essai.js';
import { FORM_JSON } from '../src/flows/form.js';
import { fr } from '../src/messages/fr.js';

const FLOW_NAME = 'peuks_essai_rdv';
const PORT = 3100;

/** Le .env du dossier principal, même depuis un dossier de travail séparé (git worktree). */
const envFile = existsSync('.env')
  ? path.resolve('.env')
  : path.resolve(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim(), '..', '.env');
process.loadEnvFile(envFile);

function env(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} est vide dans .env`);
  return v;
}

type Obj = Record<string, any>;
async function graph(pathname: string, init: { method?: string; json?: Obj; form?: FormData | URLSearchParams } = {}): Promise<Obj> {
  const res = await fetch(`https://graph.facebook.com/${env('GRAPH_API_VERSION')}/${pathname}`, {
    method: init.method ?? (init.json || init.form ? 'POST' : 'GET'),
    headers: { Authorization: `Bearer ${env('WHATSAPP_ACCESS_TOKEN')}`, ...(init.json ? { 'Content-Type': 'application/json' } : {}) },
    ...(init.json ? { body: JSON.stringify(init.json) } : init.form ? { body: init.form } : {}),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json().catch(() => ({}))) as Obj;
  if (!res.ok) throw new Error(`Meta refuse (${data.error?.code ?? res.status}) : ${data.error?.error_user_msg ?? data.error?.message ?? 'réponse inattendue'}`);
  return data;
}

const numbers = process.argv.slice(2).map((n) => n.replace(/[\s+.-]/g, ''));
if (numbers.some((n) => !/^[1-9]\d{8,14}$/.test(n))) throw new Error('Numéro attendu au format international, ex. 33612345678');

// 1. Clé privée
if (!process.env.FLOW_PRIVATE_KEY?.trim()) {
  const key = generateFlowKey();
  const before = readFileSync(envFile, 'utf8');
  appendFileSync(envFile, `${before.endsWith('\n') ? '' : '\n'}\n# Clé privée des formulaires WhatsApp (jamais dans git)\nFLOW_PRIVATE_KEY=${key}\n`);
  process.env.FLOW_PRIVATE_KEY = key;
  console.log('Clé privée créée et rangée dans .env');
}
const privateKey = readFlowKey(env('FLOW_PRIVATE_KEY'));

// 2. Le compte doit être celui de test : jamais d'essai sur un vrai numéro de salon.
const waba = env('WHATSAPP_WABA_ID');
const phones = (await graph(`${waba}/phone_numbers?fields=id,verified_name,display_phone_number`)).data as Obj[];
const phone = phones.length === 1 && phones[0]!.verified_name === 'Test Number' ? phones[0]! : null;
if (!phone) throw new Error("Ce compte WhatsApp n'est pas le compte de test de Meta : essai arrêté");

// 3. Serveur + tunnel
const mesures: Mesure[] = [];
const server = createEssaiServer({
  privateKey,
  appSecret: env('META_APP_SECRET'),
  onMesure: (m) => {
    mesures.push(m);
    console.log(`  ${new Date().toLocaleTimeString('fr-FR')}  ${m.etape.padEnd(20)} ${m.ms.toFixed(1).padStart(7)} ms  (${m.http})`);
  },
  onClientError: (e) => console.log(`  ⚠️  Erreur vue par le téléphone : ${e}`),
});
await server.app.listen({ port: PORT, host: '127.0.0.1' });

let tunnel: ChildProcess | undefined;
async function openTunnel(tries = 3): Promise<string> {
  tunnel?.kill();
  const proc = (tunnel = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${PORT}`], { stdio: ['ignore', 'ignore', 'pipe'] }));
  const base = await new Promise<string | null>((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), 20_000);
    let out = '';
    let url: string | null = null;
    proc.on('error', reject);
    proc.stderr!.on('data', (d: Buffer) => {
      out = (out + d.toString()).slice(-20_000);
      url ??= out.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? null;
      if (url && out.includes('Registered tunnel connection')) {
        clearTimeout(timer);
        resolve(url);
      }
    });
  });
  if (!base) {
    if (tries <= 1) throw new Error("Le tunnel cloudflared ne s'ouvre pas. Vérifie la connexion internet et relance.");
    console.log("Le tunnel ne s'ouvre pas, je réessaie...");
    return openTunnel(tries - 1);
  }
  // Laisse l'adresse se propager : trop tôt, Meta retient qu'elle n'existe pas.
  await sleep(4_000);
  return base;
}

async function stop(code = 0): Promise<never> {
  tunnel?.kill();
  await server.app.close();
  const ms = mesures.filter((m) => m.http === 200).map((m) => m.ms).sort((a, b) => a - b);
  if (ms.length > 0) {
    const at = (p: number) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))]!.toFixed(1);
    console.log(`\n${ms.length} réponses : médiane ${at(0.5)} ms, p90 ${at(0.9)} ms, max ${ms.at(-1)!.toFixed(1)} ms (temps du serveur seul)`);
  }
  process.exit(code);
}
process.on('SIGINT', () => void stop());

try {
  // 4. Clé publique sur le numéro de test
  const pem = publicPem(privateKey);
  const current = (await graph(`${phone.id}/whatsapp_business_encryption`).catch(() => ({}))) as Obj;
  const known = current.data?.[0] ?? current;
  if (String(known.business_public_key ?? '').trim() !== pem.trim() || known.business_public_key_signature_status !== 'VALID') {
    await graph(`${phone.id}/whatsapp_business_encryption`, { form: new URLSearchParams({ business_public_key: pem }) });
    console.log('Clé publique enregistrée sur le numéro de test');
  }

  // 5. Formulaire en brouillon
  let endpoint = `${await openTunnel()}${ESSAI_PATH}`;
  const app = await graph('app');
  const existing = ((await graph(`${waba}/flows?limit=100`)).data as Obj[]).find((f) => f.name === FLOW_NAME);
  const flowId: string =
    existing?.id ?? (await graph(`${waba}/flows`, { json: { name: FLOW_NAME, categories: ['APPOINTMENT_BOOKING'], endpoint_uri: endpoint } })).id;
  await graph(flowId, { json: { endpoint_uri: endpoint, application_id: app.id } });
  const form = new FormData();
  form.set('name', 'flow.json');
  form.set('asset_type', 'FLOW_JSON');
  form.set('file', new Blob([JSON.stringify(FORM_JSON)], { type: 'application/json' }), 'flow.json');
  const upload = await graph(`${flowId}/assets`, { form });
  if (upload.validation_errors?.length) throw new Error(`Formulaire refusé : ${JSON.stringify(upload.validation_errors, null, 1)}`);
  console.log(`Formulaire prêt (brouillon ${flowId})`);

  // Meta doit joindre le serveur (il envoie un « ping »). Sinon : nouveau tunnel, 3 essais.
  let health = await graph(`${flowId}?fields=health_status`);
  const reached = () => mesures.some((m) => m.etape === 'ping' && m.http === 200);
  for (let i = 0; !reached(); i++) {
    if (i === 9) throw new Error("Meta n'arrive pas à joindre ce PC. Relance la commande.");
    if (i % 3 === 2) {
      console.log("Meta ne joint pas ce PC, j'ouvre un autre tunnel...");
      endpoint = `${await openTunnel()}${ESSAI_PATH}`;
      await graph(flowId, { json: { endpoint_uri: endpoint, application_id: app.id } });
    }
    await sleep(2_000);
    health = await graph(`${flowId}?fields=health_status`);
  }
  for (const e of (health.health_status?.entities ?? []) as Obj[]) {
    const notes = [...(e.errors ?? []).map((x: Obj) => x.error_description), ...(e.additional_info ?? [])];
    console.log(`  ${e.entity_type} : ${e.can_send_message}${notes.length ? ` (${notes.join(' ; ')})` : ''}`);
  }

  // 6. Aperçu (toujours), puis envoi aux téléphones
  const { preview } = await graph(`${flowId}?fields=preview.invalidate(false)`);
  const previewUrl = () => {
    const url = new URL(preview.preview_url);
    url.searchParams.set('interactive', 'true');
    url.searchParams.set('flow_action', 'data_exchange');
    url.searchParams.set('flow_token', server.newToken((m) => console.log(`  Aperçu terminé. Message 2 :\n${m}`)));
    url.searchParams.set('phone_number', String(phone.display_phone_number).replace(/\D/g, ''));
    return url.toString();
  };
  console.log(`\nAperçu, à ouvrir dans un navigateur (valable 1 h, une réservation) :\n${previewUrl()}`);

  const send = (to: string, content: Obj) =>
    graph(`${phone.id}/messages`, { json: { messaging_product: 'whatsapp', recipient_type: 'individual', to, ...content } });
  for (const [i, to] of numbers.entries()) {
    const token = server.newToken((body) => {
      send(to, { type: 'text', text: { body: `${body}\n(essai, aucun vrai RDV)` } }).then(
        () => console.log(`  Téléphone ${i + 1} : formulaire terminé, message 2 envoyé`),
        (err: Error) => console.log(`  Téléphone ${i + 1} : message 2 non parti, ${err.message}`),
      );
    });
    try {
      await send(to, {
        type: 'interactive',
        interactive: {
          type: 'flow',
          body: { text: fr.formulaire.message() },
          footer: { text: fr.formulaire.secours },
          action: {
            name: 'flow',
            parameters: {
              flow_message_version: '3',
              mode: 'draft',
              flow_id: flowId,
              flow_cta: fr.formulaire.bouton,
              flow_token: token,
              flow_action: 'data_exchange',
            },
          },
        },
      });
      console.log(`Téléphone ${i + 1} : formulaire envoyé`);
    } catch (err) {
      console.log(`Téléphone ${i + 1} : PAS envoyé. ${(err as Error).message}\n  À la place, ouvre ce lien sur ce téléphone :\n  ${previewUrl()}`);
    }
  }
  console.log('\nTemps du serveur par étape (laisse cette fenêtre ouverte, Ctrl+C pour finir) :');
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  await stop(1);
}
