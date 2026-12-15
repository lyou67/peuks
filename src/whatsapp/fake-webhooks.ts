/**
 * Faux webhooks au format exact de Meta. Utilisés par les tests et par le script de
 * simulation (scripts/simulate.ts) pour jouer un client sans téléphone.
 */

interface Common {
  phoneNumberId?: string;
  /** Numéro du client (wa_id). */
  from?: string;
  wamid?: string;
}

/** Horodatage Meta (secondes depuis 1970) de maintenant. */
export const nowTs = () => String(Math.floor(Date.now() / 1000));

function envelope<V extends Record<string, unknown>>(phoneNumberId: string, value: V) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA_ID',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550000000', phone_number_id: phoneNumberId },
              ...value,
            },
          },
        ],
      },
    ],
  };
}

/** Webhook « message texte ». */
export function textWebhook(opts: Common & { text?: string; name?: string; timestamp?: string } = {}) {
  const from = opts.from ?? '33600000001';
  return envelope(opts.phoneNumberId ?? '111111111', {
    contacts: [{ profile: { name: opts.name ?? 'Sami' }, wa_id: from }],
    messages: [
      {
        from,
        id: opts.wamid ?? 'wamid.ENTRANT1',
        timestamp: opts.timestamp ?? '1765370000',
        type: 'text',
        text: { body: opts.text ?? 'Salut, je veux un RDV' },
      } as Record<string, unknown>,
    ],
  });
}

/** Webhook « clic sur un bouton ». */
export function buttonWebhook(opts: Common & { id: string; title: string; name?: string; timestamp?: string }) {
  const from = opts.from ?? '33600000001';
  return envelope(opts.phoneNumberId ?? '111111111', {
    contacts: [{ profile: { name: opts.name ?? 'Sami' }, wa_id: from }],
    messages: [
      {
        context: { from: '15550000000', id: 'wamid.SORTANT1' },
        from,
        id: opts.wamid ?? 'wamid.CLIC1',
        timestamp: opts.timestamp ?? '1765370100',
        type: 'interactive',
        interactive: { type: 'button_reply', button_reply: { id: opts.id, title: opts.title } },
      } as Record<string, unknown>,
    ],
  });
}

/**
 * Webhook « clic sur un bouton d'un MODÈLE » (réponse rapide) : Meta l'envoie en type « button »,
 * avec le payload donné à l'envoi et le texte du bouton (≠ « interactive » des messages libres).
 */
export function templateButtonWebhook(opts: Common & { payload: string; title: string; name?: string; timestamp?: string }) {
  const from = opts.from ?? '33600000001';
  return envelope(opts.phoneNumberId ?? '111111111', {
    contacts: [{ profile: { name: opts.name ?? 'Sami' }, wa_id: from }],
    messages: [
      {
        context: { from: '15550000000', id: 'wamid.SORTANT1' },
        from,
        id: opts.wamid ?? 'wamid.MODELE1',
        timestamp: opts.timestamp ?? '1765370100',
        type: 'button',
        button: { payload: opts.payload, text: opts.title },
      } as Record<string, unknown>,
    ],
  });
}

/** Webhook « choix dans une liste interactive ». */
export function listWebhook(opts: Common & { id: string; title: string; name?: string; timestamp?: string }) {
  const from = opts.from ?? '33600000001';
  return envelope(opts.phoneNumberId ?? '111111111', {
    contacts: [{ profile: { name: opts.name ?? 'Sami' }, wa_id: from }],
    messages: [
      {
        context: { from: '15550000000', id: 'wamid.SORTANT1' },
        from,
        id: opts.wamid ?? 'wamid.LISTE1',
        timestamp: opts.timestamp ?? '1765370100',
        type: 'interactive',
        interactive: { type: 'list_reply', list_reply: { id: opts.id, title: opts.title } },
      } as Record<string, unknown>,
    ],
  });
}

/** Faux webhook du clic sur une option (bouton ou ligne de liste). */
export function clickWebhook(
  option: { kind: 'button' | 'list' | 'template'; id: string; title: string },
  opts: Common & { name?: string; timestamp?: string } = {},
) {
  if (option.kind === 'template') return templateButtonWebhook({ ...opts, payload: option.id, title: option.title });
  return option.kind === 'button'
    ? buttonWebhook({ ...opts, id: option.id, title: option.title })
    : listWebhook({ ...opts, id: option.id, title: option.title });
}

/**
 * Objet `pricing` d'un webhook de statut, au format de la doc Meta (tarification par message,
 * vérifiée le 15/12/2026) : billable (obsolète), pricing_model, type, category, subtype.
 */
export interface FakePricing {
  billable: boolean;
  pricing_model: 'PMP';
  type: string;
  category: string;
  subtype?: string;
}

/** Cas types, utilisés par `npm run simulate -- statut … --pricing <cas>` et les tests. */
export const PRICING_PRESETS = {
  /** Message libre pris dans les 1 000 messages de service gratuits du mois. */
  gratuit: { billable: false, pricing_model: 'PMP', type: 'free_customer_service', category: 'service', subtype: 'free_tier' },
  /** Message libre APRÈS les 1 000 gratuits du mois : facturé au tarif « service ». */
  service: { billable: true, pricing_model: 'PMP', type: 'regular', category: 'service' },
  /** Modèle utility (rappel, alerte…) : facturé. */
  utility: { billable: true, pricing_model: 'PMP', type: 'regular', category: 'utility' },
  /** Modèle reclassé en marketing par Meta : facturé, plus cher. */
  marketing: { billable: true, pricing_model: 'PMP', type: 'regular', category: 'marketing' },
} satisfies Record<string, FakePricing>;

/** Webhook « statut » d'un message que nous avons envoyé. */
export function statusWebhook(opts: {
  wamid: string;
  status: string;
  phoneNumberId?: string;
  /** Raccourci : vrai = PRICING_PRESETS.service, faux = PRICING_PRESETS.gratuit. */
  billable?: boolean;
  pricing?: FakePricing;
}) {
  const pricing = opts.pricing ?? (opts.billable === undefined ? undefined : opts.billable ? PRICING_PRESETS.service : PRICING_PRESETS.gratuit);
  return envelope(opts.phoneNumberId ?? '111111111', {
    statuses: [
      {
        id: opts.wamid,
        status: opts.status,
        timestamp: '1765370200',
        recipient_id: '33600000001',
        ...(pricing ? { pricing } : {}),
      } as Record<string, unknown>,
    ],
  });
}
