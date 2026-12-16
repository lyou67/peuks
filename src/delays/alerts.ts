/**
 * Alertes de retard aux clients (CLAUDE.md §4.5), sur la file de tâches de 4A.
 *
 * Chaque changement de la cascade (clic +10, décision « après le suivant »…) planifie cette tâche
 * après un délai de regroupement, avec le numéro du changement. À l'exécution, si un changement
 * plus récent existe, la tâche s'efface : +10 puis +10 ne font qu'un envoi.
 *
 * - Client décalé de plus de 10 min par rapport à la dernière heure donnée : message libre si sa
 *   fenêtre de 24 h est ouverte, sinon modèle utility (2 modèles au plus par RDV).
 * - Client déjà prévenu d'un décalage plus grand : « tu peux venir à … si t'es dispo », une seule
 *   fois par RDV et en message libre uniquement. Jamais de modèle payant pour ça.
 * - Un client qu'on n'a pas pu prévenir reste dans « À prévenir » sur l'écran du barber.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { publicUrl } from '../agenda/public-link.js';
import { UPCOMING_STATUSES } from '../agenda/appointments.js';
import { DELAY_ALERT_JOB, loadDayDelay, recordNotifiedShift, type Shift } from '../agenda/delays.js';
import { parisDate } from '../agenda/time.js';
import type { Clock } from '../clock.js';
import type { Db } from '../db/client.js';
import { appointments, barbers, clients, jobs, outboundMessages, whatsappNumbers } from '../db/schema.js';
import type { JobHandler, WorkerLog } from '../jobs/worker.js';
import { fr, heure } from '../messages/fr.js';
import type { Sender, SmartSendResult } from '../whatsapp/sender.js';
import { TEMPLATES } from '../whatsapp/templates.js';

/** « Tu peux venir plus tôt » ne vaut un message que si ça lui fait gagner au moins ça. */
const MIN_EARLIER_GAIN_MINUTES = 10;

export interface DelayAlertDeps {
  db: Db;
  sender: Sender;
  clock: Clock;
  log: WorkerLog;
  /** Adresse publique du serveur : ajoute « Suivre en direct » aux messages libres. */
  publicBaseUrl?: string | undefined;
}

async function loadRecipients(db: Db, appointmentIds: string[]) {
  if (appointmentIds.length === 0) return [];
  return db
    .select({
      id: appointments.id,
      startsAt: appointments.startsAt,
      notified: appointments.notifiedShiftMinutes,
      token: appointments.publicToken,
      barberName: barbers.firstName,
      clientId: clients.id,
      waId: clients.waId,
      numberId: whatsappNumbers.id,
      phoneNumberId: whatsappNumbers.phoneNumberId,
    })
    .from(appointments)
    .innerJoin(barbers, eq(barbers.id, appointments.barberId))
    .innerJoin(clients, eq(clients.id, appointments.clientId))
    .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, clients.whatsappNumberId))
    .where(and(inArray(appointments.id, appointmentIds), inArray(appointments.status, [...UPCOMING_STATUSES])));
}

/** Le message est-il chez Meta ? (une clé « déjà utilisée » peut venir d'une erreur réseau) */
async function reachedMeta(db: Db, result: SmartSendResult): Promise<boolean> {
  if (result.outcome === 'envoye') return true;
  if (result.outcome !== 'deja_envoye' || !result.outboundId) return false;
  const [row] = await db.select({ status: outboundMessages.status }).from(outboundMessages).where(eq(outboundMessages.id, result.outboundId));
  return row !== undefined && row.status !== 'failed' && row.status !== 'en_cours';
}

export function delayAlertHandler(deps: DelayAlertDeps): JobHandler {
  const { db, sender, log } = deps;
  return {
    async run(job) {
      const p = job.payload as { barberId?: string; day?: string; revision?: number };
      if (!p.barberId || !p.day) return 'ignore';
      const now = deps.clock();
      if (parisDate(now) !== p.day) return 'ignore';
      const delay = await loadDayDelay(db, p.barberId, p.day, now);
      if (delay.revision !== p.revision) {
        log.info({ jobId: job.id }, 'Alertes de retard : un changement plus récent enverra les messages');
        return 'ignore';
      }

      const byId = new Map<string, Shift>(delay.shifts.filter((s) => s.needsNotice || s.canComeEarlierAt).map((s) => [s.id, s]));
      const failures: string[] = [];
      for (const r of await loadRecipients(db, [...byId.keys()])) {
        const s = byId.get(r.id)!;
        const base = {
          from: { id: r.numberId, phoneNumberId: r.phoneNumberId },
          to: { kind: 'client' as const, clientId: r.clientId, waId: r.waId },
          purpose: 'alerte_retard' as const,
          appointmentId: r.id,
        };
        if (s.needsNotice) {
          const url = publicUrl(deps.publicBaseUrl, r.token);
          const result = await sender.smartSend({
            ...base,
            sendKey: `alerte:${r.id}:${r.startsAt.getTime()}:${s.shiftMinutes}`,
            template: {
              def: TEMPLATES.alerteRetard,
              params: { barber: r.barberName, heure_prevue: heure(r.startsAt), nouvelle_heure: heure(s.newStartsAt) },
              buttonIds: [],
            },
            free: {
              key: 'alerte_retard',
              content: { type: 'text', body: fr.alerteRetard(r.barberName, r.startsAt, s.newStartsAt, url) },
            },
          });
          if (await reachedMeta(db, result)) await recordNotifiedShift(db, r.id, s.shiftMinutes);
          else if (result.outcome === 'echec') failures.push(result.error);
          else log.info({ appointmentId: r.id, outcome: result.outcome }, 'Alerte de retard non envoyée : au barber de prévenir');
        } else if (s.canComeEarlierAt && r.notified - s.shiftMinutes >= MIN_EARLIER_GAIN_MINUTES) {
          const result = await sender.smartSend({
            ...base,
            sendKey: `plus_tot:${r.id}:${r.startsAt.getTime()}`,
            free: { key: 'retard_plus_tot', content: { type: 'text', body: fr.peutVenirPlusTot(s.canComeEarlierAt) } },
          });
          // Message de confort : un refus de Meta ne relance pas la tâche.
          if (result.outcome === 'echec') log.info({ appointmentId: r.id }, '« Tu peux venir plus tôt » refusé par Meta');
        }
      }
      if (failures.length > 0) throw new Error(`Alerte de retard refusée par Meta (${failures.length}) : ${failures[0]}`);
      return 'fait';
    },
  };
}

/**
 * Les alertes du dernier changement sont-elles sur le point de partir ? Tant que oui, l'écran ne
 * propose pas au barber d'écrire lui-même (le client recevrait deux messages). Dès qu'une tentative
 * a raté, « Ouvrir WhatsApp » revient.
 */
export async function alertsPending(db: Db, opts: { barberId: string; day: string; revision: number }): Promise<boolean> {
  if (opts.revision === 0) return false;
  const [job] = await db
    .select({ status: jobs.status, attempts: jobs.attempts })
    .from(jobs)
    .where(eq(jobs.dedupeKey, `alerte_retard:${opts.barberId}:${opts.day}:${opts.revision}`));
  if (!job || job.status === 'fait' || job.status === 'ignore' || job.status === 'echec') return false;
  return job.status === 'en_cours' ? job.attempts <= 1 : job.attempts === 0;
}

export { DELAY_ALERT_JOB };
