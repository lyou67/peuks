/**
 * Petit moteur de gabarits HTML : tout ce qui est inséré avec html`…` est échappé
 * (protection contre l'injection de code via un prénom de client, un nom de prestation…),
 * sauf ce qui vient déjà d'un html`…`.
 */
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

const CSS = `
*{box-sizing:border-box}body{margin:0;font:16px/1.4 system-ui,-apple-system,sans-serif;background:#f4f4f5;color:#18181b}
main{max-width:560px;margin:0 auto;padding:12px}h1{font-size:20px;margin:8px 0}h2{font-size:16px;margin:0 0 8px}
.card{background:#fff;border-radius:12px;padding:12px;margin:10px 0;box-shadow:0 1px 2px #0001}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.grow{flex:1}.muted{color:#71717a;font-size:14px}
button,.btn{font:inherit;border:0;border-radius:10px;padding:10px 12px;background:#18181b;color:#fff;text-decoration:none;display:inline-block;cursor:pointer}
.btn.light,button.light{background:#e4e4e7;color:#18181b}.btn.green,button.green{background:#15803d}.btn.red,button.red{background:#b91c1c}
.big{font-size:22px;font-weight:700}input,select{font:inherit;padding:8px;border:1px solid #d4d4d8;border-radius:8px;max-width:100%}
input[type=text],input[type=url]{width:100%}label{display:block;margin:6px 0}form.inline{display:inline}
.ok{background:#dcfce7}.err{background:#fee2e2}.badge{font-size:12px;padding:2px 6px;border-radius:6px;background:#e4e4e7}
.appt{border-top:1px solid #e4e4e7;padding:8px 0}.appt:first-child{border-top:0}.late{color:#b45309;font-weight:600}
nav a{margin-right:12px}
`;

export function page(title: string, body: Raw): string {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title><style>${CSS}</style></head><body><main>${body.s}</main></body></html>`;
}

/** Bouton qui envoie un petit formulaire POST (champs cachés). */
export function postButton(action: string, label: string, fields: Record<string, string> = {}, cls = ''): Raw {
  const hidden = Object.entries(fields).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`);
  return html`<form class="inline" method="post" action="${action}">${hidden}<button class="${cls}">${label}</button></form>`;
}
