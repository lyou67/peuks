/**
 * Les webhooks de Meta passent par la file de tâches : le serveur ENREGISTRE l'événement, répond
 * 200 à Meta, puis le worker le traite. Si le serveur redémarre pendant le traitement, la tâche
 * est reprise (au lieu d'être perdue : Meta ne renvoie pas un webhook qui a eu son 200).
 *
 * RGPD : le payload contient le texte du client ; il est vidé dès que la tâche est terminée.
 */
import { createHash } from 'node:crypto';
import type { Clock } from '../clock.js';
import type { Db } from '../db/client.js';
import { eventKey, handleEvent, type HandlerDeps } from '../bot/handle-event.js';
import type { WebhookEvent } from '../whatsapp/parse.js';
import { enqueue } from './queue.js';
import type { JobHandler } from './worker.js';

export const WEBHOOK_JOB = 'webhook_event';

/** Un événement Meta → données JSON de la tâche (les dates deviennent du texte). */
export function serializeEvent(event: WebhookEvent): Record<string, unknown> {
  return event.kind === 'message' ? { ...event, timestamp: event.timestamp?.toISOString() ?? null } : { ...event };
}

export function deserializeEvent(data: Record<string, unknown>): WebhookEvent {
  if (data.kind === 'message') {
    const ts = typeof data.timestamp === 'string' ? new Date(data.timestamp) : null;
    return { ...(data as unknown as WebhookEvent & { kind: 'message' }), timestamp: ts };
  }
  return data as unknown as WebhookEvent;
}

/** Une empreinte : l'identifiant Meta contient le numéro, il n'a rien à faire dans la clé. */
export const webhookJobKey = (key: string) => `webhook:${createHash('sha256').update(key).digest('hex')}`;

/** Enregistre l'événement dans la file. Un webhook renvoyé par Meta n'ajoute pas de 2e tâche. */
export async function enqueueWebhookEvent(db: Db, event: WebhookEvent, clock: Clock): Promise<void> {
  await enqueue(db, {
    type: WEBHOOK_JOB,
    runAt: clock(),
    payload: { event: serializeEvent(event) },
    dedupeKey: webhookJobKey(eventKey(event)),
  });
}

export function webhookJobHandler(deps: HandlerDeps): JobHandler {
  return {
    clearPayloadWhenDone: true,
    async run(job) {
      const data = (job.payload as { event?: Record<string, unknown> }).event;
      if (!data) return 'ignore';
      await handleEvent(deps, deserializeEvent(data));
      return 'fait';
    },
  };
}
