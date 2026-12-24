/**
 * Petit moteur de gabarits HTML : tout ce qui est inséré avec html`…` est échappé
 * (protection contre l'injection de code via un prénom de client, un nom de prestation…),
 * sauf ce qui vient déjà d'un html`…`.
 */
import { ICONS } from './icons.js';
import { BG, CLIENT_JS, CSS, THEME_BOOT } from './theme.js';

export class Raw {
  constructor(readonly s: string) {}
  toString() {
    return this.s;
  }
}

export function escapeHtml(v: string): string {
  return v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

type Value = Raw | string | number | null | undefined | false | Value[];

function render(v: Value): string {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return escapeHtml(String(v));
}

export function html(strings: TemplateStringsArray, ...values: Value[]): Raw {
  let out = strings[0] ?? '';
  values.forEach((v, i) => {
    out += render(v) + (strings[i + 1] ?? '');
  });
  return new Raw(out);
}

export interface Header {
  title: string;
  /** Rôle affiché après le titre : « Salon X · gérant ». Il n'est jamais coupé, le titre si. */
  role?: string;
  left?: Raw | null;
}

export interface PageOptions {
  /** Écran barber : installable sur l'écran d'accueil. Jamais sur la page publique des clients. */
  app?: boolean;
  /**
   * Écran connecté seulement : ni pincement ni double appui, comme une app. La page de retard des
   * clients et les pages ouvertes sans être connecté gardent le zoom.
   */
  noZoom?: boolean;
  /** Barre d'onglets du bas. */
  nav?: Raw | null;
}

/** Ce qui rend l'écran installable sur l'iPhone (« Sur l'écran d'accueil ») : nom, icône, plein écran. */
const APP_HEAD = `<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icones/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Peuks"><meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="theme-color" content="${BG.dark}">`;

/** Système, clair, nuit : comme dans les applis Claude. */
const THEME_SWITCH = `<div class="themes" id="theme" role="group" aria-label="Apparence">${(
  [
    ['system', 'Comme le téléphone', ICONS.monitor],
    ['light', 'Mode clair', ICONS.sun],
    ['dark', 'Mode nuit', ICONS.moon],
  ] as const
)
  .map(([mode, label, icon]) => `<button type="button" data-mode="${mode}" aria-label="${label}" title="${label}">${icon}</button>`)
  .join('')}</div>`;

export function page(title: string, body: Raw, header: Header = { title }, options: PageOptions = {}): string {
  const zoom = options.noZoom ? ',maximum-scale=1,user-scalable=no' : '';
  return `<!doctype html><html lang="fr" data-theme="dark"${options.noZoom ? ' data-nozoom' : ''}><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1${zoom},viewport-fit=cover"><meta name="robots" content="noindex">
<meta name="referrer" content="same-origin">${options.app ? APP_HEAD : ''}
<title>${escapeHtml(title)}</title><script>${THEME_BOOT}</script>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400..700&display=swap" media="print" onload="this.media='all'">
<style>${CSS}</style></head><body${options.nav ? ' class="tabs"' : ''}>
<header class="top">${header.left?.s ?? ''}<h1><span class="who">${escapeHtml(header.title)}</span>${header.role ? `<span class="role"><span class="sep"> · </span>${escapeHtml(header.role)}</span>` : ''}</h1>${THEME_SWITCH}</header>
<main>${body.s}</main>${options.nav?.s ?? ''}<script>${CLIENT_JS}</script></body></html>`;
}

/** Bouton qui envoie un petit formulaire POST (champs cachés). `confirm` : question posée avant l'envoi. */
export function postButton(action: string, label: string, fields: Record<string, string> = {}, cls = '', confirm?: string): Raw {
  const hidden = Object.entries(fields).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`);
  return html`<form class="inline" method="post" action="${action}" ${confirm ? html`data-confirm="${confirm}"` : null}>${hidden}<button class="${cls}">${label}</button></form>`;
}
