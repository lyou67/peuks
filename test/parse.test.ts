import { describe, expect, it } from 'vitest';
import { parseWebhook } from '../src/whatsapp/parse.js';
import { buttonWebhook, statusWebhook, textWebhook } from './helpers.js';

describe('lecture des webhooks WhatsApp', () => {
  it('lit un message texte', () => {
    const [e] = parseWebhook(textWebhook({ text: 'Dispo samedi ?', wamid: 'wamid.A', name: 'Sami' }));
    expect(e).toEqual({
      kind: 'message',
      phoneNumberId: '111111111',
      wamid: 'wamid.A',
      from: '33600000001',
      profileName: 'Sami',
      timestamp: new Date(1765370000 * 1000),
      content: { type: 'text', text: 'Dispo samedi ?' },
    });
  });

  it('lit un clic sur un bouton', () => {
    const [e] = parseWebhook(buttonWebhook({ id: 'menu_reserver', title: 'Réserver' }));
    expect(e?.kind).toBe('message');
    expect(e?.kind === 'message' && e.content).toEqual({ type: 'button_reply', id: 'menu_reserver', title: 'Réserver' });
  });

  it('lit un choix dans une liste', () => {
    const payload = buttonWebhook({ id: 'x', title: 'x' });
    const msg = payload.entry[0]!.changes[0]!.value.messages[0]!;
    msg.interactive = { type: 'list_reply', list_reply: { id: 'creneau_14h', title: '14h00' } } as never;
    const [e] = parseWebhook(payload);
    expect(e?.kind === 'message' && e.content).toEqual({ type: 'list_reply', id: 'creneau_14h', title: '14h00' });
  });

  it('lit un statut avec les infos de facturation', () => {
    const [e] = parseWebhook(statusWebhook({ wamid: 'wamid.S', status: 'delivered', billable: false }));
    expect(e).toEqual({
      kind: 'status',
      phoneNumberId: '111111111',
      wamid: 'wamid.S',
      status: 'delivered',
      billable: false,
      pricingCategory: 'service',
      pricingType: 'free_customer_service',
      pricingSubtype: 'free_tier',
      errorCode: null,
    });
  });

  it('transforme un type inconnu (image, sticker, vocal…) en « unsupported » sans planter', () => {
    const payload = textWebhook();
    const msg = payload.entry[0]!.changes[0]!.value.messages[0]! as Record<string, unknown>;
    delete msg.text;
    msg.type = 'sticker';
    msg.sticker = { id: 'media1' };
    const [e] = parseWebhook(payload);
    expect(e?.kind === 'message' && e.content).toEqual({ type: 'unsupported', rawType: 'sticker' });
  });

  it('ignore les payloads bizarres sans planter', () => {
    for (const p of [null, undefined, 42, 'texte', [], {}, { object: 'page' }, { object: 'whatsapp_business_account', entry: 'x' }]) {
      expect(parseWebhook(p)).toEqual([]);
    }
    const sansMetadata = textWebhook() as { entry: { changes: { value: Record<string, unknown> }[] }[] };
    delete sansMetadata.entry[0]!.changes[0]!.value.metadata;
    expect(parseWebhook(sansMetadata)).toEqual([]);
  });
});
