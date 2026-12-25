/** Ce qui suit un RDV pris, par les boutons ou par le formulaire. */
import { and, eq, gte, isNull, lte, or } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { clients, outboundMessages } from '../db/schema.js';

/** PS avis Google : au moins ce nombre de RDV honorés… */
export const REVIEW_PS_MIN_HONORED = 3;
/** … et pas plus d'un PS par client sur cette durée. */
export const REVIEW_PS_COOLDOWN_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * PS avis Google : renvoie le lien s'il faut l'ajouter à « C'est calé », et note la date tout de
 * suite (en une seule requête, pour ne jamais l'envoyer deux fois). Conditions : lien renseigné,
 * option du salon activée, client avec au moins 3 RDV honorés, pas de PS depuis 60 jours.
 */
export async function claimReviewPs(
  db: Db,
  opts: { salon: { googleReviewUrl: string | null; reviewPsEnabled: boolean }; clientId: string; now: Date },
): Promise<string | null> {
  const { googleReviewUrl, reviewPsEnabled } = opts.salon;
  if (!googleReviewUrl || !reviewPsEnabled) return null;
  const cutoff = new Date(opts.now.getTime() - REVIEW_PS_COOLDOWN_DAYS * DAY_MS);
  const claimed = await db
    .update(clients)
    .set({ lastReviewPsAt: opts.now })
    .where(
      and(
        eq(clients.id, opts.clientId),
        gte(clients.honoredCount, REVIEW_PS_MIN_HONORED),
        or(isNull(clients.lastReviewPsAt), lte(clients.lastReviewPsAt, cutoff)),
      ),
    )
    .returning({ id: clients.id });
  return claimed.length > 0 ? googleReviewUrl : null;
}

/** Rattache au RDV les messages envoyés pendant ce parcours (coût Meta par RDV). */
export async function linkFlowMessages(
  db: Db,
  opts: { clientId: string; numberId: string; since: Date; appointmentId: string },
): Promise<void> {
  await db
    .update(outboundMessages)
    .set({ appointmentId: opts.appointmentId })
    .where(
      and(
        eq(outboundMessages.clientId, opts.clientId),
        eq(outboundMessages.whatsappNumberId, opts.numberId),
        isNull(outboundMessages.appointmentId),
        gte(outboundMessages.createdAt, opts.since),
      ),
    );
}
