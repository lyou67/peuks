/**
 * Mode simulation (WHATSAPP_DRY_RUN=true) : remplace l'appel à Meta.
 * Le message n'est PAS envoyé ; il est affiché dans le terminal, et l'expéditeur
 * (sender.ts) l'enregistre en base avec le statut « simule ».
 *
 * Le numéro du client est masqué à l'affichage (33 6…01) : pas de donnée perso en clair
 * dans les logs, même en local.
 *
 * Les options (boutons, lignes de liste) sont numérotées : `npm run simulate -- choix 2`
 * clique sur la 2e.
 */
import { randomUUID } from 'node:crypto';
import type { GraphApi } from './graph-api.js';
import { extractLink } from './simulation.js';
import { TEMPLATES } from './templates.js';

export function maskPhone(waId: string): string {
  if (waId.length <= 6) return '…';
  return `${waId.slice(0, 4)}…${waId.slice(-2)}`;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null;

/** Transforme un payload Cloud API en texte lisible pour le terminal. */
export function describePayload(payload: Obj): string {
  const lines: string[] = [];
  const to = typeof payload.to === 'string' ? maskPhone(payload.to) : '?';

  if (payload.type === 'text' && isObj(payload.text)) {
    lines.push(`À ${to} · texte`);
    lines.push(...String(payload.text.body).split('\n').map((l) => `  │ ${l}`));
  } else if (payload.type === 'interactive' && isObj(payload.interactive)) {
    const it = payload.interactive;
    const body = isObj(it.body) ? String(it.body.text) : '';
    const action = isObj(it.action) ? it.action : {};
    lines.push(`À ${to} · ${it.type === 'list' ? 'liste interactive' : it.type === 'cta_url' ? 'bouton lien' : it.type === 'flow' ? 'formulaire' : 'boutons'}`);
    if (isObj(it.header)) lines.push(`  │ [titre] ${String(it.header.text)}`);
    lines.push(...body.split('\n').map((l) => `  │ ${l}`));
    if (isObj(it.footer)) lines.push(`  │ [pied] ${String(it.footer.text)}`);
    let n = 0;
    if (Array.isArray(action.buttons)) {
      const titles = action.buttons.map((b) => `${++n} [${isObj(b) && isObj(b.reply) ? String(b.reply.title) : '?'}]`);
      lines.push(`  └ ${titles.join('  ')}`);
    }
    if (Array.isArray(action.sections)) {
      lines.push(`  └ bouton de liste : [${String(action.button)}]`);
      for (const s of action.sections) {
        if (!isObj(s)) continue;
        if (s.title) lines.push(`     ${String(s.title)}`);
        for (const r of Array.isArray(s.rows) ? s.rows : []) {
          if (isObj(r)) lines.push(`     ${++n}. ${String(r.title)}${r.description ? ` — ${String(r.description)}` : ''}`);
        }
      }
    }
    if (it.type === 'flow') lines.push(`  └ [${String((action.parameters as { flow_cta?: unknown }).flow_cta)}]`);
    const link = extractLink(payload);
    if (link) {
      const parameters = action.parameters as { display_text?: unknown };
      lines.push(`  └ [${String(parameters.display_text)}] → ${link}`, '  ↳ pour l’ouvrir : npm run simulate -- lien');
    }
    if (n > 0) lines.push('  ↳ pour cliquer : npm run simulate -- choix <numéro>');
  } else if (payload.type === 'template' && isObj(payload.template)) {
    const t = payload.template;
    lines.push(`À ${to} · MODÈLE ${String(t.name)} (payant hors quota)`);
    const def = Object.values(TEMPLATES).find((d) => d.name === t.name);
    let n = 0;
    for (const c of Array.isArray(t.components) ? t.components : []) {
      if (!isObj(c) || !Array.isArray(c.parameters)) continue;
      if (c.type === 'body') {
        for (const p of c.parameters) if (isObj(p)) lines.push(`  │ {{${String(p.parameter_name)}}} = ${String(p.text)}`);
      } else if (c.type === 'button') {
        const p = c.parameters[0];
        lines.push(`  └ ${++n} [${def?.buttons[Number(c.index)] ?? 'bouton'}] → ${isObj(p) ? String(p.payload) : '?'}`);
      }
    }
    if (n > 0) lines.push('  ↳ pour cliquer : npm run simulate -- choix <numéro>  (ou : viens, annule, prends)');
  } else {
    lines.push(`À ${to} · ${String(payload.type)}`);
  }
  return lines.join('\n');
}

/**
 * @param onSent appelé avec chaque message « envoyé » (le serveur s'en sert pour noter les
 *   options du dernier message de chaque client, relues par `npm run simulate -- choix N`).
 */
export function createDryRunGraphApi(
  print: (text: string) => void = (t) => process.stdout.write(t + '\n'),
  onSent?: (to: string, payload: Obj, phoneNumberId: string) => void,
): GraphApi {
  return {
    async sendMessage(phoneNumberId, payload) {
      if (onSent && typeof payload.to === 'string') onSent(payload.to, payload, phoneNumberId);
      print(`\n📵 SIMULATION — message NON envoyé à Meta\n${describePayload(payload)}\n`);
      return { wamid: `wamid.SIMU.${randomUUID()}`, simulated: true };
    },
  };
}
