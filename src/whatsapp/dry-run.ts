/**
 * Mode simulation (WHATSAPP_DRY_RUN=true) : remplace l'appel à Meta.
 * Le message n'est PAS envoyé ; il est affiché dans le terminal, et l'expéditeur
 * (sender.ts) l'enregistre en base avec le statut « simule ».
 *
 * Le numéro du client est masqué à l'affichage (33 6…01) : pas de donnée perso en clair
 * dans les logs, même en local.
 */
import type { GraphApi } from './graph-api.js';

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
    lines.push(`À ${to} · ${it.type === 'list' ? 'liste interactive' : 'boutons'}`);
    if (isObj(it.header)) lines.push(`  │ [titre] ${String(it.header.text)}`);
    lines.push(...body.split('\n').map((l) => `  │ ${l}`));
    if (isObj(it.footer)) lines.push(`  │ [pied] ${String(it.footer.text)}`);
    if (Array.isArray(action.buttons)) {
      const titles = action.buttons.map((b) => (isObj(b) && isObj(b.reply) ? `[${String(b.reply.title)}]` : '[?]'));
      lines.push(`  └ ${titles.join(' ')}`);
    }
    if (Array.isArray(action.sections)) {
      lines.push(`  └ bouton de liste : [${String(action.button)}]`);
      for (const s of action.sections) {
        if (!isObj(s)) continue;
        if (s.title) lines.push(`     ${String(s.title)}`);
        for (const r of Array.isArray(s.rows) ? s.rows : []) {
          if (isObj(r)) lines.push(`     • ${String(r.title)}${r.description ? ` — ${String(r.description)}` : ''}  (id: ${String(r.id)})`);
        }
      }
    }
  } else {
    lines.push(`À ${to} · ${String(payload.type)}`);
  }
  return lines.join('\n');
}

export function createDryRunGraphApi(print: (text: string) => void = (t) => process.stdout.write(t + '\n')): GraphApi {
  return {
    async sendMessage(_phoneNumberId, payload) {
      print(`\n📵 SIMULATION — message NON envoyé à Meta\n${describePayload(payload)}\n`);
      return { wamid: null, simulated: true };
    },
  };
}
