/**
 * Gestion des modèles chez Meta (WhatsApp Business Management API), en appels HTTP directs :
 * - POST /{WABA_ID}/message_templates : soumettre un modèle ;
 * - GET  /{WABA_ID}/message_templates?fields=… : lire leur statut.
 * Doc officielle vérifiée le 15/12/2026. Le token n'est jamais affiché.
 */
import { creationPayload, TEMPLATE_LANGUAGE, type TemplateDef } from './templates.js';

export interface RemoteTemplate {
  id: string;
  name: string;
  language: string;
  /** APPROVED, PENDING, REJECTED, PAUSED, DISABLED… */
  status: string;
  /** UTILITY attendu. MARKETING = Meta l'a reclassé (plus cher) : à signaler, pas à accepter. */
  category: string;
  rejectedReason: string | null;
}

export class TemplateApiError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly code: string | null,
  ) {
    super(message);
    this.name = 'TemplateApiError';
  }
}

export interface TemplateApi {
  list(): Promise<RemoteTemplate[]>;
  create(t: TemplateDef): Promise<{ id: string; status: string; category: string }>;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null;
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

export function createTemplateApi(opts: {
  version: string;
  accessToken: string;
  wabaId: string;
  fetchFn?: typeof fetch;
}): TemplateApi {
  const fetchFn = opts.fetchFn ?? fetch;
  const base = `https://graph.facebook.com/${opts.version}/${encodeURIComponent(opts.wabaId)}/message_templates`;
  const headers = { Authorization: `Bearer ${opts.accessToken}`, 'Content-Type': 'application/json' };

  async function call(url: string, init: RequestInit): Promise<Obj> {
    const res = await fetchFn(url, { ...init, headers, signal: AbortSignal.timeout(15_000) });
    const data = (await res.json().catch(() => null)) as Obj | null;
    if (res.ok && data) return data;
    const err = data && isObj(data.error) ? data.error : {};
    const detail = str(err.error_user_msg) ?? str(err.message) ?? `HTTP ${res.status}`;
    throw new TemplateApiError(detail, res.status, err.code !== undefined ? String(err.code) : null);
  }

  return {
    async list() {
      const out: RemoteTemplate[] = [];
      let url: string | null = `${base}?fields=${encodeURIComponent('id,name,language,status,category,rejected_reason')}&limit=100`;
      // Pagination : Meta renvoie paging.next tant qu'il reste des modèles.
      for (let page = 0; url && page < 50; page++) {
        const data = await call(url, { method: 'GET' });
        for (const t of Array.isArray(data.data) ? data.data : []) {
          if (!isObj(t)) continue;
          out.push({
            id: str(t.id) ?? '?',
            name: str(t.name) ?? '?',
            language: str(t.language) ?? '?',
            status: str(t.status) ?? '?',
            category: str(t.category) ?? '?',
            rejectedReason: str(t.rejected_reason),
          });
        }
        url = isObj(data.paging) ? str(data.paging.next) : null;
      }
      return out;
    },

    async create(t) {
      const data = await call(base, { method: 'POST', body: JSON.stringify(creationPayload(t)) });
      return { id: str(data.id) ?? '?', status: str(data.status) ?? '?', category: str(data.category) ?? '?' };
    },
  };
}

/** Modèles de Peuks tels que Meta les voit (même nom, langue fr). */
export function findRemote(remote: RemoteTemplate[], t: TemplateDef): RemoteTemplate | null {
  return remote.find((r) => r.name === t.name && r.language === TEMPLATE_LANGUAGE) ?? null;
}

/** Meta a-t-il changé la catégorie ? (UTILITY attendu) */
export const isRecategorized = (category: string) => category.toUpperCase() !== 'UTILITY';
