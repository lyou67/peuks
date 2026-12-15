/**
 * Tâches liées à un RDV (CLAUDE.md §4.3), toutes sur la file de tâches de l'étape 4A :
 *
 * - `rappel_veille` : la veille à 18h (réglable par salon). TOUJOURS planifiée ; toute l'éligibilité
 *   (jours, habitué fiable, créneau très demandé, forçage du salon) est évaluée à l'ENVOI. Si le RDV
 *   n'est pas éligible, la tâche est « ignorée ». Un RDV pris après l'heure d'envoi n'en reçoit pas.
 *   Une fois le rappel parti, le RDV passe « non confirmé » jusqu'à un clic « Je viens ».
 * - `message_matin` (option du salon, désactivée par défaut) : à 8h le jour du RDV, seulement si le
 *   client n'a pas répondu au rappel.
 * - `liberation_matin` : à l'heure limite (10h), libère la place d'un RDV resté « non confirmé »
 *   APRÈS le message du matin, puis lance la liste d'attente. Compte comme une annulation tardive.
 * - `marquer_honore` : 24 h après l'heure du RDV, « honoré » sauf si le barber a posé un lapin.
 *
 * Un RDV déplacé ou annulé : l'ancienne tâche est ignorée par le worker (même id, autre heure) ; le
 * déplacement replanifie des tâches avec l'heure dans la clé. Chaque envoi a une clé d'idempotence.
 */
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { autoHonor } from '../agenda/day.js';
import { addDays, parisDate } from '../agenda/time.js';
import type { Clock } from '../clock.js';
import type { Db } from '../db/client.js';
import { appointments, barbers, clients, outboundMessages, salons, services, whatsappNumbers } from '../db/schema.js';
import { enqueue } from '../jobs/queue.js';
import type { JobHandler, WorkerLog } from '../jobs/worker.js';
import { enPhrase, heure } from '../messages/fr.js';
import { enqueueFreedSlot } from '../waitlist/offers.js';
import { hasWaitlistOnRange } from '../waitlist/entries.js';
import type { Sender, SmartSendResult } from '../whatsapp/sender.js';
import { TEMPLATES } from '../whatsapp/templates.js';
import { reminderButtonIds } from './ids.js';
import {
  morningApplies,
  morningDeadline,
  morningSendTime,
  reminderDecision,
  reminderSendTime,
  type Policy,
} from './rules.js';

export const REMINDER_JOB = 'rappel_veille';
export const MORNING_JOB = 'message_matin';
export const RELEASE_JOB = 'liberation_matin';
export const HONOR_JOB = 'marquer_honore';

const DAY_MS = 24 * 60 * 60_000;

// ---------------------------------------------------------------------------
// Planification
// ---------------------------------------------------------------------------

/**
 * Planifie les tâches d'un RDV qui vient d'être créé ou déplacé. Les heures viennent des réglages
 * du salon au moment de la planification. Aucune décision d'éligibilité ici (voir `rappel_veille`).
 */
export async function planAppointmentJobs(db: Db, opts: { appointmentId: string; now: Date }): Promise<void> {
  const [row] = await db
    .select({
      barberId: appointments.barberId,
      startsAt: appointments.startsAt,
      reminderTime: salons.reminderTime,
      morningMessageTime: salons.morningMessageTime,
      morningDeadline: salons.morningConfirmationDeadline,
    })
    .from(appointments)
    .innerJoin(barbers, eq(barbers.id, appointments.barberId))
    .innerJoin(salons, eq(salons.id, barbers.salonId))
    .where(eq(appointments.id, opts.appointmentId));
  if (!row) return;

  const appointment = { id: opts.appointmentId, startsAt: row.startsAt };
  const suffix = `${opts.appointmentId}:${row.startsAt.getTime()}`;
  const plan = async (type: string, runAt: Date, dedupe: string) => {
    // Une heure d'envoi déjà passée : rien à planifier (« RDV pris après l'heure d'envoi : pas de rappel »).
    if (runAt.getTime() <= opts.now.getTime()) return;
    await enqueue(db, { type, runAt, dedupeKey: `${dedupe}:${suffix}`, appointment, payload: {} });
  };

  await plan(REMINDER_JOB, reminderSendTime(row.startsAt, row.reminderTime), 'rappel');
  await plan(MORNING_JOB, morningSendTime(row.startsAt, row.morningMessageTime), 'matin');
  await plan(RELEASE_JOB, morningDeadline(row.startsAt, row.morningDeadline), 'liberation');
  await plan(HONOR_JOB, new Date(row.startsAt.getTime() + DAY_MS), 'honore');
}

// ---------------------------------------------------------------------------
// Traitements
// ---------------------------------------------------------------------------

export interface ReminderDeps {
  db: Db;
  sender: Sender;
  clock: Clock;
  policy: Policy;
  log: WorkerLog;
}

/** Le RDV d'une tâche, avec tout ce qu'il faut pour écrire au client. */
async function loadContext(db: Db, appointmentId: string | null) {
  if (!appointmentId) return null;
  const [r] = await db
    .select({
      id: appointments.id,
      status: appointments.status,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      barberId: appointments.barberId,
      barberName: barbers.firstName,
      salonId: salons.id,
      remindEveryone: salons.remindEveryone,
      morningEnabled: salons.morningConfirmationEnabled,
      morningDeadline: salons.morningConfirmationDeadline,
      serviceName: services.name,
      clientId: clients.id,
      waId: clients.waId,
      honoredCount: clients.honoredCount,
      lateCancelCount: clients.lateCancelCount,
      numberId: whatsappNumbers.id,
      phoneNumberId: whatsappNumbers.phoneNumberId,
    })
    .from(appointments)
    .innerJoin(barbers, eq(barbers.id, appointments.barberId))
    .innerJoin(salons, eq(salons.id, barbers.salonId))
    .innerJoin(clients, eq(clients.id, appointments.clientId))
    .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, clients.whatsappNumberId))
    .leftJoin(services, eq(services.id, appointments.serviceId))
    .where(eq(appointments.id, appointmentId));
  return r ?? null;
}
type Context = NonNullable<Awaited<ReturnType<typeof loadContext>>>;

/** Résultat d'un envoi → résultat de la tâche. Un refus de Meta relance la tâche (nouvelle tentative). */
function jobOutcome(result: SmartSendResult, log: WorkerLog, what: string): 'fait' | 'ignore' {
  if (result.outcome === 'envoye' || result.outcome === 'deja_envoye') return 'fait';
  if (result.outcome === 'echec') throw new Error(`${what} : refusé par Meta (${result.error})`);
  log.info({ reason: result.reason }, `${what} non envoyé`);
  return 'ignore';
}

const sent = (r: SmartSendResult) => r.outcome === 'envoye' || r.outcome === 'deja_envoye';

export function reminderHandlers(deps: ReminderDeps): Record<string, JobHandler> {
  const { db, sender, clock, policy, log } = deps;

  /** Rappel de la veille. */
  const reminder: JobHandler = {
    async run(job) {
      const c = await loadContext(db, job.appointmentId);
      if (!c) return 'ignore';
      const now = clock();
      // Un rappel dit « demain » : s'il part en retard (panne), il ne part pas du tout.
      if (parisDate(now) !== addDays(parisDate(c.startsAt), -1)) {
        log.info({ jobId: job.id }, "Rappel trop tard (ce n'est plus la veille) : ignoré");
        return 'ignore';
      }
      const veryRequested = await hasWaitlistOnRange(db, {
        salonId: c.salonId,
        barberId: c.barberId,
        startsAt: c.startsAt,
        endsAt: c.endsAt,
        now,
      });
      const decision = reminderDecision({
        startsAt: c.startsAt,
        client: c,
        remindEveryone: c.remindEveryone,
        veryRequested,
      });
      if (!decision.send) {
        log.info({ jobId: job.id, reason: decision.reason }, 'Rappel non nécessaire : ignoré');
        return 'ignore';
      }

      const result = await sender.smartSend({
        from: { id: c.numberId, phoneNumberId: c.phoneNumberId },
        to: { kind: 'client', clientId: c.clientId, waId: c.waId },
        purpose: 'rappel',
        sendKey: `rappel:${c.id}:${c.startsAt.getTime()}`,
        appointmentId: c.id,
        template: {
          def: TEMPLATES.rappelVeille,
          params: { heure: heure(c.startsAt), barber: c.barberName, prestation: enPhrase(c.serviceName ?? 'coupe') },
          buttonIds: [...reminderButtonIds(c.id, c.startsAt)],
        },
      });
      if (sent(result)) await markUnconfirmed(db, c.id);
      return jobOutcome(result, log, 'Rappel de la veille');
    },
  };

  /** Message du matin : seulement si le client n'a pas répondu au rappel. */
  const morning: JobHandler = {
    async run(job) {
      const c = await loadContext(db, job.appointmentId);
      if (!c || !c.morningEnabled) return 'ignore';
      if (c.status !== 'non_confirme') return 'ignore'; // « Je viens » déjà cliqué, ou pas de rappel envoyé
      if (!morningApplies(c.startsAt, c.morningDeadline, policy.morningGapMinutes)) return 'ignore';
      const now = clock();
      const deadline = morningDeadline(c.startsAt, c.morningDeadline);
      if (parisDate(now) !== parisDate(c.startsAt) || now.getTime() >= deadline.getTime()) return 'ignore';

      const result = await sender.smartSend({
        from: { id: c.numberId, phoneNumberId: c.phoneNumberId },
        to: { kind: 'client', clientId: c.clientId, waId: c.waId },
        purpose: 'confirmation_matin',
        sendKey: `matin:${c.id}:${c.startsAt.getTime()}`,
        appointmentId: c.id,
        template: {
          def: TEMPLATES.confirmationMatin,
          params: { heure: heure(c.startsAt), barber: c.barberName, heure_limite: heure(deadline) },
          buttonIds: [...reminderButtonIds(c.id, c.startsAt)],
        },
      });
      return jobOutcome(result, log, 'Message du matin');
    },
  };

  /** Heure limite : la place d'un RDV resté sans réponse est libérée, puis proposée à la liste d'attente. */
  const release: JobHandler = {
    async run(job) {
      const c = await loadContext(db, job.appointmentId);
      if (!c || !c.morningEnabled || c.status !== 'non_confirme') return 'ignore';
      if (!morningApplies(c.startsAt, c.morningDeadline, policy.morningGapMinutes)) return 'ignore';
      const now = clock();
      if (now.getTime() >= c.startsAt.getTime()) return 'ignore';
      // Jamais de libération sans que le client ait reçu le message du matin.
      const [msg] = await db
        .select({ id: outboundMessages.id })
        .from(outboundMessages)
        .where(
          and(
            eq(outboundMessages.appointmentId, c.id),
            eq(outboundMessages.purpose, 'confirmation_matin'),
            ne(outboundMessages.status, 'failed'),
          ),
        )
        .limit(1);
      if (!msg) return 'ignore';

      // Un seul UPDATE : si « Je viens » arrive au même moment, il gagne ou perd franchement.
      const released = await db
        .update(appointments)
        .set({ status: 'annule', cancelledAt: now, cancelledBy: 'systeme', updatedAt: now })
        .where(and(eq(appointments.id, c.id), eq(appointments.status, 'non_confirme')))
        .returning({ id: appointments.id });
      if (released.length === 0) return 'ignore';
      // Faute de réponse au message de 10h : comptée comme une annulation tardive.
      await db.update(clients).set({ lateCancelCount: sql`${clients.lateCancelCount} + 1` }).where(eq(clients.id, c.clientId));
      await enqueueFreedSlot(db, { barberId: c.barberId, startsAt: c.startsAt, eventId: `${c.id}:l`, excludeClientId: c.clientId }, now);
      log.info({ appointmentId: c.id }, 'Place libérée faute de réponse au message du matin');
      return 'fait';
    },
  };

  /** 24 h après l'heure du RDV : honoré, sauf lapin. */
  const honor: JobHandler = {
    async run(job) {
      if (!job.appointmentId) return 'ignore';
      return (await autoHonor(db, { appointmentId: job.appointmentId })) ? 'fait' : 'ignore';
    },
  };

  return { [REMINDER_JOB]: reminder, [MORNING_JOB]: morning, [RELEASE_JOB]: release, [HONOR_JOB]: honor };
}

/** Le rappel est parti : le RDV est « non confirmé » tant que le client ne clique pas « Je viens ». */
async function markUnconfirmed(db: Db, appointmentId: string): Promise<void> {
  await db
    .update(appointments)
    .set({ status: 'non_confirme', updatedAt: sql`now()` })
    .where(and(eq(appointments.id, appointmentId), inArray(appointments.status, ['confirme'])));
}
