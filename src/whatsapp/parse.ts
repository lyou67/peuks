/**
 * Transforme le JSON d'un webhook WhatsApp Cloud API en une liste d'événements simples.
 * Ne plante jamais : tout ce qui n'est pas reconnu devient `unsupported` ou est ignoré.
 *
 * Forme reçue (simplifiée) :
 * { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
 *     metadata: { phone_number_id, display_phone_number },
 *     contacts: [{ wa_id, profile: { name } }],
 *     messages: [...], statuses: [...] } }] }] }
 */

export type InboundContent =
  | { type: 'text'; text: string }
  | { type: 'button_reply'; id: string; title: string }
  | { type: 'list_reply'; id: string; title: string }
  | { type: 'unsupported'; rawType: string };

export interface InboundMessageEvent {
  kind: 'message';
  phoneNumberId: string;
  wamid: string;
  /** Numéro du client (wa_id). */
  from: string;
  profileName: string | null;
  timestamp: Date | null;
  content: InboundContent;
}

export interface StatusEvent {
  kind: 'status';
  phoneNumberId: string;
  /** wamid du message QUE NOUS avons envoyé. */
  wamid: string;
  status: string;
  /** Objet `pricing` de Meta (présent dans UN SEUL des webhooks sent / delivered / read). Obsolète selon Meta. */
  billable: boolean | null;
  /** utility, service, marketing… = le tarif appliqué. */
  pricingCategory: string | null;
  /** regular = facturé ; free_customer_service, free_entry_point… = gratuit. Source de vérité. */
  pricingType: string | null;
  /** free_tier = pris dans les 1 000 messages de service gratuits du mois. */
  pricingSubtype: string | null;
  errorCode: string | null;
}

export type WebhookEvent = InboundMessageEvent | StatusEvent;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

function parseTimestamp(v: unknown): Date | null {
  const s = str(v);
  if (!s || !/^\d+$/.test(s)) return null;
  return new Date(Number(s) * 1000);
}

function parseContent(msg: Obj): InboundContent {
  const type = str(msg.type) ?? 'inconnu';

  if (type === 'text' && isObj(msg.text)) {
    const body = str(msg.text.body);
    if (body) return { type: 'text', text: body };
  }

  if (type === 'interactive' && isObj(msg.interactive)) {
    const it = msg.interactive;
    if (it.type === 'button_reply' && isObj(it.button_reply)) {
      const id = str(it.button_reply.id);
      if (id) return { type: 'button_reply', id, title: str(it.button_reply.title) ?? '' };
    }
    if (it.type === 'list_reply' && isObj(it.list_reply)) {
      const id = str(it.list_reply.id);
      if (id) return { type: 'list_reply', id, title: str(it.list_reply.title) ?? '' };
    }
    return { type: 'unsupported', rawType: `interactive:${str(it.type) ?? 'inconnu'}` };
  }

  // Clic sur un bouton « réponse rapide » d'un message modèle (utilisé à l'étape 4).
  if (type === 'button' && isObj(msg.button)) {
    const id = str(msg.button.payload);
    if (id) return { type: 'button_reply', id, title: str(msg.button.text) ?? '' };
  }

  return { type: 'unsupported', rawType: type };
}

export function parseWebhook(payload: unknown): WebhookEvent[] {
  const events: WebhookEvent[] = [];
  if (!isObj(payload) || payload.object !== 'whatsapp_business_account') return events;

  for (const entry of arr(payload.entry)) {
    if (!isObj(entry)) continue;
    for (const change of arr(entry.changes)) {
      if (!isObj(change) || change.field !== 'messages' || !isObj(change.value)) continue;
      const value = change.value;
      const phoneNumberId = isObj(value.metadata) ? str(value.metadata.phone_number_id) : null;
      if (!phoneNumberId) continue;

      const names = new Map<string, string>();
      for (const c of arr(value.contacts)) {
        if (!isObj(c)) continue;
        const waId = str(c.wa_id);
        const name = isObj(c.profile) ? str(c.profile.name) : null;
        if (waId && name) names.set(waId, name);
      }

      for (const m of arr(value.messages)) {
        if (!isObj(m)) continue;
        const wamid = str(m.id);
        const from = str(m.from);
        if (!wamid || !from) continue;
        events.push({
          kind: 'message',
          phoneNumberId,
          wamid,
          from,
          profileName: names.get(from) ?? null,
          timestamp: parseTimestamp(m.timestamp),
          content: parseContent(m),
        });
      }

      for (const s of arr(value.statuses)) {
        if (!isObj(s)) continue;
        const wamid = str(s.id);
        const status = str(s.status);
        if (!wamid || !status) continue;
        const pricing = isObj(s.pricing) ? s.pricing : null;
        const firstError = arr(s.errors).find(isObj);
        events.push({
          kind: 'status',
          phoneNumberId,
          wamid,
          status,
          billable: pricing && typeof pricing.billable === 'boolean' ? pricing.billable : null,
          pricingCategory: pricing ? str(pricing.category) : null,
          pricingType: pricing ? str(pricing.type) : null,
          pricingSubtype: pricing ? str(pricing.subtype) : null,
          errorCode: firstError && firstError.code !== undefined ? String(firstError.code) : null,
        });
      }
    }
  }
  return events;
}
