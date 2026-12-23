/**
 * Outils du mode simulation : « cliquer » sur la Nᵉ option du dernier message reçu.
 *
 * Le serveur (en WHATSAPP_DRY_RUN=true seulement) note les options du dernier message envoyé à
 * chaque client dans un fichier local ignoré par git (.simulation/). Le script
 * `npm run simulate -- choix 2` le relit et envoie le bon faux webhook (clic bouton ou liste).
 * Les tests utilisent les mêmes fonctions, avec les messages du faux Meta.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TEMPLATES } from './templates.js';

export interface SimOption {
  /** template = bouton « réponse rapide » d'un modèle (Meta le renvoie en type « button »). */
  kind: 'button' | 'list' | 'template';
  id: string;
  title: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null;

/** Les options cliquables d'un message (payload Cloud API), dans l'ordre d'affichage. */
export function extractOptions(payload: Obj): SimOption[] {
  if (payload.type === 'template' && isObj(payload.template)) {
    const t = payload.template;
    const def = Object.values(TEMPLATES).find((d) => d.name === t.name);
    const options: SimOption[] = [];
    for (const c of Array.isArray(t.components) ? t.components : []) {
      if (!isObj(c) || c.type !== 'button' || !Array.isArray(c.parameters)) continue;
      const p = c.parameters[0];
      const index = Number(c.index);
      if (isObj(p) && typeof p.payload === 'string') options.push({ kind: 'template', id: p.payload, title: def?.buttons[index] ?? `Bouton ${index + 1}` });
    }
    return options;
  }
  if (payload.type !== 'interactive' || !isObj(payload.interactive)) return [];
  const action = isObj(payload.interactive.action) ? payload.interactive.action : {};
  const options: SimOption[] = [];
  for (const b of Array.isArray(action.buttons) ? action.buttons : []) {
    if (isObj(b) && isObj(b.reply)) options.push({ kind: 'button', id: String(b.reply.id), title: String(b.reply.title) });
  }
  for (const s of Array.isArray(action.sections) ? action.sections : []) {
    if (!isObj(s)) continue;
    for (const r of Array.isArray(s.rows) ? s.rows : []) {
      if (isObj(r)) options.push({ kind: 'list', id: String(r.id), title: String(r.title) });
    }
  }
  return options;
}

/** Choisit une option par son numéro (1, 2…), son identifiant ou son titre exact. */
export function pickOption(options: SimOption[], choice: string): SimOption | null {
  if (/^\d+$/.test(choice)) return options[Number(choice) - 1] ?? null;
  const lower = choice.toLowerCase();
  return options.find((o) => o.id === choice) ?? options.find((o) => o.title.toLowerCase() === lower) ?? null;
}

// ---------------------------------------------------------------------------
// Fichier local du dernier message (mode simulation uniquement)
// ---------------------------------------------------------------------------

const DEFAULT_DIR = '.simulation';
const FILE = 'derniers-messages.json';

/** Le numéro n'est pas écrit en clair dans le fichier. */
const keyFor = (waId: string) => createHash('sha256').update(waId).digest('hex').slice(0, 16);

interface Entry {
  at: string;
  options: SimOption[];
  /** Le numéro Peuks qui a envoyé ce message : « choix » répond au même. */
  phoneNumberId?: string;
  /** Lien du dernier bouton « Écrire à … » reçu (report vers un collègue). */
  link?: string;
}

/** Le lien d'un message à bouton URL, sinon null. */
export function extractLink(payload: Obj): string | null {
  if (payload.type !== 'interactive' || !isObj(payload.interactive) || payload.interactive.type !== 'cta_url') return null;
  const action = payload.interactive.action;
  const parameters = isObj(action) ? action.parameters : null;
  return isObj(parameters) && typeof parameters.url === 'string' ? parameters.url : null;
}

/** « https://wa.me/33700000099?text=RDV-7F3K » → le numéro visé et le message tout prêt. */
export function parseWaMeLink(link: string): { digits: string; text: string } | null {
  const url = new URL(link);
  const digits = url.pathname.replace(/\D/g, '');
  const text = url.searchParams.get('text');
  return url.hostname === 'wa.me' && digits && text ? { digits, text } : null;
}

function readAll(dir: string): Record<string, Entry> {
  try {
    return JSON.parse(readFileSync(join(dir, FILE), 'utf8')) as Record<string, Entry>;
  } catch {
    return {};
  }
}

export function recordLastMessage(to: string, payload: Obj, dir = DEFAULT_DIR, phoneNumberId?: string): void {
  const all = readAll(dir);
  const link = extractLink(payload) ?? all[keyFor(to)]?.link;
  all[keyFor(to)] = { at: new Date().toISOString(), options: extractOptions(payload), phoneNumberId, ...(link ? { link } : {}) };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, FILE), JSON.stringify(all, null, 2));
}

export function readLastOptions(to: string, dir = DEFAULT_DIR): SimOption[] | null {
  return readAll(dir)[keyFor(to)]?.options ?? null;
}

export const readLastNumber = (to: string, dir = DEFAULT_DIR): string | null => readAll(dir)[keyFor(to)]?.phoneNumberId ?? null;
export const readLastLink = (to: string, dir = DEFAULT_DIR): string | null => readAll(dir)[keyFor(to)]?.link ?? null;
