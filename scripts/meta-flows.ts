/** Ce que les deux scripts du formulaire font chez Meta : clé, formulaire, publication. */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import type { KeyObject } from 'node:crypto';
import path from 'node:path';
import { generateFlowKey, publicPem, readFlowKey } from '../src/flows/crypto.js';
import { FORM_JSON } from '../src/flows/form.js';

export type Obj = Record<string, any>;

/** Le .env du dossier principal, même depuis un dossier de travail séparé (git worktree). */
const envFile = existsSync('.env')
  ? path.resolve('.env')
  : path.resolve(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim(), '..', '.env');
process.loadEnvFile(envFile);

export function env(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} est vide dans .env`);
  return v;
}

export async function graph(pathname: string, init: { json?: Obj; form?: FormData | URLSearchParams } = {}): Promise<Obj> {
  const res = await fetch(`https://graph.facebook.com/${env('GRAPH_API_VERSION')}/${pathname}`, {
    method: init.json || init.form ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${env('WHATSAPP_ACCESS_TOKEN')}`, ...(init.json ? { 'Content-Type': 'application/json' } : {}) },
    ...(init.json ? { body: JSON.stringify(init.json) } : init.form ? { body: init.form } : {}),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json().catch(() => ({}))) as Obj;
  if (!res.ok) throw new Error(`Meta refuse (${data.error?.code ?? res.status}) : ${data.error?.error_user_msg ?? data.error?.message ?? 'réponse inattendue'}`);
  return data;
}

/** La clé privée du .env. Créée si elle manque ; jamais affichée. */
export function flowKey(): KeyObject {
  if (!process.env.FLOW_PRIVATE_KEY?.trim()) {
    const key = generateFlowKey();
    const before = readFileSync(envFile, 'utf8');
    // La ligne vide de .env.example, si elle a été recopiée, serait lue en premier.
    if (/^FLOW_PRIVATE_KEY=\s*$/m.test(before)) throw new Error('Supprime la ligne vide FLOW_PRIVATE_KEY= de ton .env, puis relance');
    appendFileSync(envFile, `${before.endsWith('\n') ? '' : '\n'}\n# Clé privée des formulaires WhatsApp (jamais dans git)\nFLOW_PRIVATE_KEY=${key}\n`);
    process.env.FLOW_PRIVATE_KEY = key;
    console.log('Clé privée créée et rangée dans .env');
  }
  return readFlowKey(env('FLOW_PRIVATE_KEY'));
}

export async function hasPublicKey(phoneId: string, key: KeyObject): Promise<boolean> {
  const current = (await graph(`${phoneId}/whatsapp_business_encryption`).catch(() => ({}))) as Obj;
  const known = current.data?.[0] ?? current;
  return String(known.business_public_key ?? '').trim() === publicPem(key).trim() && known.business_public_key_signature_status === 'VALID';
}

export const sendPublicKey = (phoneId: string, key: KeyObject) =>
  graph(`${phoneId}/whatsapp_business_encryption`, { form: new URLSearchParams({ business_public_key: publicPem(key) }) });

export async function findFlow(waba: string, name: string): Promise<Obj | undefined> {
  return ((await graph(`${waba}/flows?limit=100&fields=id,name,status`)).data as Obj[]).find((f) => f.name === name);
}

/** Crée le brouillon s'il n'existe pas, puis y met nos écrans. Meta vérifie tout ici. */
export async function uploadForm(waba: string, name: string, endpoint: string, existing?: Obj): Promise<string> {
  const id: string =
    existing?.id ?? (await graph(`${waba}/flows`, { json: { name, categories: ['APPOINTMENT_BOOKING'], endpoint_uri: endpoint } })).id;
  await graph(id, { json: { endpoint_uri: endpoint, application_id: (await graph('app')).id } });
  const form = new FormData();
  form.set('name', 'flow.json');
  form.set('asset_type', 'FLOW_JSON');
  form.set('file', new Blob([JSON.stringify(FORM_JSON)], { type: 'application/json' }), 'flow.json');
  const upload = await graph(`${id}/assets`, { form });
  if (upload.validation_errors?.length) throw new Error(`Formulaire refusé : ${JSON.stringify(upload.validation_errors, null, 1)}`);
  return id;
}
