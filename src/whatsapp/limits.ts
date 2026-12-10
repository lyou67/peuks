/**
 * Limites de caractères de la WhatsApp Cloud API, relevées dans la documentation officielle
 * de Meta le 10/12/2026 :
 * - https://developers.facebook.com/docs/whatsapp/cloud-api/messages/interactive-reply-buttons-messages
 * - https://developers.facebook.com/docs/whatsapp/cloud-api/messages/interactive-list-messages
 * - https://developers.facebook.com/docs/whatsapp/cloud-api/messages/text-messages
 *
 * La doc ne dit pas comment les emojis sont comptés : on compte en unités UTF-16
 * (`string.length`, un emoji = 2), ce qui est plus prudent que de compter les caractères visibles.
 */
export const LIMITS = {
  text: { body: 4096 },
  buttons: { body: 1024, footer: 60, maxButtons: 3, buttonTitle: 20, buttonId: 256 },
  list: {
    body: 4096,
    header: 60,
    footer: 60,
    buttonLabel: 20,
    maxSections: 10,
    maxRows: 10,
    sectionTitle: 24,
    rowTitle: 24,
    rowDescription: 72,
    rowId: 200,
  },
} as const;

export class WhatsAppLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WhatsAppLimitError';
  }
}

export function assertMaxLength(value: string, max: number, field: string): void {
  if (value.length === 0) throw new WhatsAppLimitError(`${field} est vide`);
  if (value.length > max) {
    throw new WhatsAppLimitError(`${field} fait ${value.length} caractères (max ${max})`);
  }
}
