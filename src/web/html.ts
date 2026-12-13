/**
 * Petit moteur de gabarits HTML : tout ce qui est inséré avec html`…` est échappé
 * (protection contre l'injection de code via un prénom de client, un nom de prestation…),
 * sauf ce qui vient déjà d'un html`…`.
 */
import { CLIENT_JS, CSS, THEME_BOOT } from './theme.js';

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
  left?: Raw | null;
  right?: Raw | null;
}

export function page(title: string, body: Raw, header: Header = { title }): string {
  return `<!doctype html><html lang="fr" data-theme="dark"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex">
<meta name="referrer" content="same-origin">
<title>${escapeHtml(title)}</title><script>${THEME_BOOT}</script>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Unbounded:wght@600;700&display=swap">
<style>${CSS}</style></head><body>
<header class="top">${header.left?.s ?? ''}<h1>${escapeHtml(header.title)}</h1>${header.right?.s ?? ''}<button type="button" id="theme" class="hbtn" aria-label="Thème clair ou sombre">☀️</button></header>
<main>${body.s}</main><script>${CLIENT_JS}</script></body></html>`;
}

/** Bouton qui envoie un petit formulaire POST (champs cachés). `confirm` : question posée avant l'envoi. */
export function postButton(action: string, label: string, fields: Record<string, string> = {}, cls = '', confirm?: string): Raw {
  const hidden = Object.entries(fields).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`);
  return html`<form class="inline" method="post" action="${action}" ${confirm ? html`data-confirm="${confirm}"` : null}>${hidden}<button class="${cls}">${label}</button></form>`;
}
