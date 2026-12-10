/**
 * Envoi d'un message WhatsApp + enregistrement dans outbound_messages.
 * Chaque envoi laisse une ligne (même en cas d'échec) pour pouvoir compter les messages par
 * numéro et par mois, et calculer le coût Meta par RDV.
 */
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { outboundMessages } from '../db/schema.js';
import { GraphApiError, type GraphApi } from './graph-api.js';
import { buildPayload, type OutboundContent } from './payloads.js';

export type MessageCategory = 'service' | 'utility' | 'marketing';

export interface SendRequest {
  /** Notre numéro WhatsApp (ligne de whatsapp_numbers). */
  from: { id: string; phoneNumberId: string };
  /** wa_id du client. */
  to: string;
  clientId?: string | null;
  appointmentId?: string | null;
  /** service = réponse dans la fenêtre de 24 h ; utility = modèle (rappels, retards…). */
  category: MessageCategory;
  /** Clé du texte dans src/messages/fr.ts, enregistrée à la place du contenu (RGPD). */
  messageKey: string;
  content: OutboundContent;
}

export type SendResult =
  | { ok: true; simulated: false; wamid: string; outboundId: string }
  | { ok: true; simulated: true; wamid: null; outboundId: string }
  | { ok: false; outboundId: string; error: string };

export interface Sender {
  send(req: SendRequest): Promise<SendResult>;
}

export function createSender(db: Db, api: GraphApi): Sender {
  return {
    async send(req) {
      // Construit (et vérifie les limites) avant d'enregistrer quoi que ce soit.
      const payload = buildPayload(req.to, req.content);

      const [row] = await db
        .insert(outboundMessages)
        .values({
          whatsappNumberId: req.from.id,
          clientId: req.clientId ?? null,
          appointmentId: req.appointmentId ?? null,
          category: req.category,
          type: req.content.type,
          messageKey: req.messageKey,
          status: 'en_cours',
        })
        .returning({ id: outboundMessages.id });
      if (!row) throw new Error('Insertion outbound_messages impossible');

      try {
        const result = await api.sendMessage(req.from.phoneNumberId, payload);
        if (result.simulated) {
          await db
            .update(outboundMessages)
            .set({ status: 'simule', statusUpdatedAt: new Date() })
            .where(eq(outboundMessages.id, row.id));
          return { ok: true, simulated: true, wamid: null, outboundId: row.id };
        }
        // Meta a accepté le message : on le note « sent » ; delivered / read arriveront par webhook.
        await db
          .update(outboundMessages)
          .set({ wamid: result.wamid, status: 'sent', statusUpdatedAt: new Date() })
          .where(eq(outboundMessages.id, row.id));
        return { ok: true, simulated: false, wamid: result.wamid, outboundId: row.id };
      } catch (err) {
        const code = err instanceof GraphApiError ? (err.code ?? `http_${err.httpStatus}`) : 'reseau';
        await db
          .update(outboundMessages)
          .set({ status: 'failed', errorCode: code, statusUpdatedAt: new Date() })
          .where(eq(outboundMessages.id, row.id));
        return { ok: false, outboundId: row.id, error: err instanceof Error ? err.message : String(err) };
      }
    },
  };
}
