/**
 * Worker de la file de tâches. Il tourne dans le même service Railway que le serveur web.
 *
 * Pour chaque tâche prise (voir claimDueJobs) :
 * 1. si elle est liée à un RDV qui a été annulé ou déplacé entre-temps → « ignore » ;
 * 2. sinon on lance son traitement ;
 * 3. réussite → « fait » ; erreur → nouvelle tentative plus tard (1 min, 5 min, 30 min, 2 h),
 *    puis « echec » après la dernière tentative, avec une ligne d'erreur dans les logs.
 *
 * Idempotence : une tâche peut être jouée deux fois (serveur coupé juste après un envoi, avant
 * d'avoir noté « fait »). Les traitements doivent donc l'accepter : les envois passent par
 * l'envoi intelligent avec une clé d'envoi unique, qui refuse le 2e envoi.
 */
import { and, eq } from 'drizzle-orm';
import { UPCOMING_STATUSES } from '../agenda/appointments.js';
import type { Clock } from '../clock.js';
import type { Db } from '../db/client.js';
import { appointments, jobs } from '../db/schema.js';
import { claimDueJobs, retryDelayMs, STALE_LOCK_MS, type JobRow } from './queue.js';

/** « ignore » : la tâche n'a plus d'objet (le traitement l'a constaté lui-même). */
export type JobOutcome = 'fait' | 'ignore';

export interface JobHandler {
  run(job: JobRow): Promise<JobOutcome | void>;
  /** Vider `payload` une fois la tâche terminée (il contient des données personnelles). */
  clearPayloadWhenDone?: boolean;
}

export interface WorkerLog {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface WorkerDeps {
  db: Db;
  clock: Clock;
  log: WorkerLog;
  handlers: Record<string, JobHandler>;
  /** Tâches prises d'un coup. */
  batchSize?: number;
  /** Attente entre deux tours quand il n'y a rien à faire (ms). */
  pollMs?: number;
  staleMs?: number;
}

export interface Worker {
  /** Un tour : prend les tâches dues et les traite. Renvoie le nombre de tâches traitées. */
  runOnce(): Promise<number>;
  /** Enchaîne les tours jusqu'à ce qu'il n'y ait plus de tâche due (tests, simulation). */
  runUntilIdle(maxRounds?: number): Promise<number>;
  /** Démarre la boucle (serveur). */
  start(): void;
  /** Réveille la boucle tout de suite (ex. un webhook vient d'arriver). */
  wake(): void;
  /** Arrête la boucle et attend la fin du tour en cours. */
  stop(): Promise<void>;
}

/** Le RDV lié est-il toujours là, actif, à la même heure ? */
async function appointmentStillValid(db: Db, job: JobRow): Promise<boolean> {
  if (!job.appointmentStartsAt) return true; // tâche sans RDV
  if (!job.appointmentId) return false; // RDV supprimé
  const [appt] = await db
    .select({ status: appointments.status, startsAt: appointments.startsAt })
    .from(appointments)
    .where(eq(appointments.id, job.appointmentId));
  if (!appt) return false;
  if (!(UPCOMING_STATUSES as readonly string[]).includes(appt.status)) return false;
  return appt.startsAt.getTime() === job.appointmentStartsAt.getTime();
}

export function createWorker(deps: WorkerDeps): Worker {
  const { db, clock, log, handlers } = deps;
  const batchSize = deps.batchSize ?? 10;
  const pollMs = deps.pollMs ?? 1000;

  /** Termine la tâche, seulement si personne ne l'a reprise entre-temps. */
  async function finish(job: JobRow, patch: Partial<typeof jobs.$inferInsert>): Promise<void> {
    await db
      .update(jobs)
      .set(patch)
      .where(and(eq(jobs.id, job.id), eq(jobs.status, 'en_cours'), eq(jobs.lockedAt, job.lockedAt!)));
  }

  async function processJob(job: JobRow): Promise<void> {
    const handler = handlers[job.type];
    const clear = handler?.clearPayloadWhenDone ? { payload: {} } : {};
    try {
      if (!handler) throw new Error(`Type de tâche inconnu : ${job.type}`);
      if (!(await appointmentStillValid(db, job))) {
        await finish(job, { status: 'ignore', finishedAt: clock(), lockedAt: null, ...clear });
        log.info({ jobId: job.id, type: job.type }, 'Tâche ignorée : RDV annulé ou déplacé');
        return;
      }
      const outcome = (await handler.run(job)) ?? 'fait';
      await finish(job, { status: outcome, finishedAt: clock(), lockedAt: null, lastError: null, ...clear });
    } catch (err) {
      // Message d'erreur du code (pas de contenu de message client), tronqué.
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      if (job.attempts >= job.maxAttempts) {
        await finish(job, { status: 'echec', finishedAt: clock(), lockedAt: null, lastError: message, ...clear });
        log.error({ jobId: job.id, type: job.type, attempts: job.attempts, error: message }, 'Tâche en ÉCHEC après toutes les tentatives');
      } else {
        const runAt = new Date(clock().getTime() + retryDelayMs(job.attempts));
        await finish(job, { status: 'a_faire', runAt, lockedAt: null, lastError: message });
        log.warn({ jobId: job.id, type: job.type, attempts: job.attempts, runAt, error: message }, 'Tâche ratée : nouvelle tentative prévue');
      }
    }
  }

  async function runOnce(): Promise<number> {
    const claimed = await claimDueJobs(db, { now: clock(), limit: batchSize, staleMs: deps.staleMs ?? STALE_LOCK_MS });
    for (const job of claimed) await processJob(job);
    return claimed.length;
  }

  let running = false;
  let loop: Promise<void> | null = null;
  let wakeUp: (() => void) | null = null;

  async function mainLoop(): Promise<void> {
    while (running) {
      let n = 0;
      try {
        n = await runOnce();
      } catch (err) {
        log.error({ error: err instanceof Error ? err.message : String(err) }, 'Erreur du worker (on réessaie)');
      }
      if (n === 0 && running) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, pollMs);
          wakeUp = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wakeUp = null;
      }
    }
  }

  return {
    runOnce,
    async runUntilIdle(maxRounds = 100) {
      let total = 0;
      for (let i = 0; i < maxRounds; i++) {
        const n = await runOnce();
        if (n === 0) break;
        total += n;
      }
      return total;
    },
    start() {
      if (running) return;
      running = true;
      loop = mainLoop();
    },
    wake() {
      wakeUp?.();
    },
    async stop() {
      running = false;
      wakeUp?.();
      await loop;
    },
  };
}
