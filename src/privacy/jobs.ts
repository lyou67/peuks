/** Tâches liées à l'effacement et à la conservation des données. */
import { and, eq, lt } from 'drizzle-orm';
import type { Clock } from '../clock.js';
import type { Db } from '../db/client.js';
import { appointments, barbers, inboundEvents, jobs } from '../db/schema.js';
import { MISUNDERSTOOD_KEEP_DAYS, purgeMisunderstood } from '../incompris/record.js';
import { enqueue } from '../jobs/queue.js';
import type { JobHandler } from '../jobs/worker.js';
import { fr, heure, jourLong } from '../messages/fr.js';
import { parisDate } from '../agenda/time.js';
import { barberSendingNumber } from '../whatsapp/contacts.js';
import { META_REFUSAL, type Sender } from '../whatsapp/sender.js';
import { TEMPLATES } from '../whatsapp/templates.js';
import { hideSentMessage } from './erase.js';

export const ERASE_NOTICE_JOB = 'suppression_barber';
export const ERASE_CONFIRM_JOB = 'suppression_confirmation';
export const PURGE_JOB = 'purge_quotidienne';

/**
 * Durée de conservation des messages reçus (type, client, date) : CELLE QUE LA PAGE DE
 * CONFIDENTIALITÉ ANNONCE. Elle n'en annonce pas encore : rien n'est effacé tant que ce n'est pas
 * décidé.
 */
export const EVENTS_KEEP_DAYS: number | null = null;

const DAY_MS = 24 * 60 * 60_000;

export async function purge(db: Db, now: Date, eventsKeepDays: number | null = EVENTS_KEEP_DAYS): Promise<void> {
  await purgeMisunderstood(db, now);
  // Un message dont le traitement a échoué garde son texte dans la tâche : même durée.
  await db
    .update(jobs)
    .set({ payload: {} })
    .where(and(eq(jobs.type, 'webhook_event'), eq(jobs.status, 'echec'), lt(jobs.createdAt, new Date(now.getTime() - MISUNDERSTOOD_KEEP_DAYS * DAY_MS))));
  if (eventsKeepDays !== null) {
    await db.delete(inboundEvents).where(lt(inboundEvents.receivedAt, new Date(now.getTime() - eventsKeepDays * DAY_MS)));
  }
}

const dayNumber = (instant: Date) => Math.floor(instant.getTime() / DAY_MS);

/** Une purge par jour : la clé empêche d'en planifier deux. */
export async function planPurge(db: Db, day: number): Promise<void> {
  await enqueue(db, { type: PURGE_JOB, runAt: new Date(day * DAY_MS), dedupeKey: `${PURGE_JOB}:${day}` });
}

/** À amorcer au démarrage du serveur ; ensuite la tâche se replanifie seule. */
export const startPurge = (db: Db, now: Date) => planPurge(db, dayNumber(now));

export function privacyHandlers(deps: { db: Db; sender: Sender; clock: Clock; log: { info(o: object, m: string): void; warn(o: object, m: string): void } }): Record<string, JobHandler> {
  const { db, sender, clock, log } = deps;
  return {
    [PURGE_JOB]: {
      async run() {
        await planPurge(db, dayNumber(clock()) + 1);
        await purge(db, clock());
        return 'fait';
      },
    },

    [ERASE_NOTICE_JOB]: {
      async run(job) {
        const { appointmentId } = job.payload as { appointmentId?: string };
        if (!appointmentId) return 'ignore';
        const [a] = await db
          .select({ startsAt: appointments.startsAt, barberId: barbers.id, salonId: barbers.salonId, personalPhone: barbers.personalPhone })
          .from(appointments)
          .innerJoin(barbers, eq(barbers.id, appointments.barberId))
          .where(eq(appointments.id, appointmentId));
        if (!a) return 'ignore';
        const from = a.personalPhone ? await barberSendingNumber(db, { id: a.barberId, salonId: a.salonId }) : null;
        if (!from) {
          log.info({ appointmentId }, "RDV annulé par un effacement : pas de numéro perso, le barber le voit sur son écran");
          return 'fait';
        }
        const result = await sender.smartSend({
          from,
          to: { kind: 'barber', barberId: a.barberId, waId: a.personalPhone! },
          purpose: 'barber',
          sendKey: `${ERASE_NOTICE_JOB}:${appointmentId}`,
          appointmentId,
          template: { def: TEMPLATES.rdvAnnuleBarber, params: { jour: jourLong(parisDate(a.startsAt)), heure: heure(a.startsAt) }, buttonIds: [] },
        });
        if (result.outcome === 'echec') {
          // Modèle pas encore approuvé par Meta : l'écran suffit, inutile de réessayer.
          if (!result.error.includes(`${META_REFUSAL}132001]`)) throw new Error(`Barber pas prévenu : ${result.error}`);
          log.warn({ appointmentId }, 'Modèle « RDV annulé » pas encore approuvé : le barber le voit sur son écran');
        }
        return 'fait';
      },
    },

    [ERASE_CONFIRM_JOB]: {
      clearPayloadWhenDone: true,
      async run(job) {
        const p = job.payload as { numberId?: string; phoneNumberId?: string; waId?: string; cancelled?: boolean };
        if (!p.numberId || !p.phoneNumberId || !p.waId) return 'ignore';
        const result = await sender.send({
          from: { id: p.numberId, phoneNumberId: p.phoneNumberId },
          to: p.waId,
          category: 'service',
          messageKey: 'suppression_faite',
          content: { type: 'text', body: fr.suppression.faite(p.cancelled === true) },
          sendKey: `${ERASE_CONFIRM_JOB}:${job.id}`,
        });
        await hideSentMessage(db, result.outboundId);
        return 'fait';
      },
    },
  };
}
