/**
 * File de tâches persistée en base (table `jobs`).
 *
 * - `enqueue` planifie une tâche. Avec une `dedupeKey`, la même tâche n'est jamais planifiée deux
 *   fois (ex. un webhook que Meta renvoie, ou « rappel:<rdv> »).
 * - `claimDueJobs` prend les tâches dues en UNE requête : `UPDATE … WHERE id IN (SELECT … FOR
 *   UPDATE SKIP LOCKED)`. Deux workers qui tournent en même temps ne prennent jamais la même
 *   tâche : chacun saute les lignes que l'autre a verrouillées.
 * - Une tâche restée « en_cours » trop longtemps (serveur coupé en plein traitement) est reprise.
 */
import { and, asc, eq, inArray, lt, lte, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { jobs } from '../db/schema.js';

export type JobRow = typeof jobs.$inferSelect;

export interface EnqueueOptions {
  type: string;
  runAt: Date;
  payload?: Record<string, unknown>;
  /** Clé unique : si une tâche porte déjà cette clé, rien n'est ajouté. */
  dedupeKey?: string;
  /** RDV lié : la tâche sera ignorée s'il est annulé ou déplacé d'ici là. */
  appointment?: { id: string; startsAt: Date };
  maxAttempts?: number;
}

/** Délais avant chaque nouvelle tentative : 1 min, 5 min, 30 min, puis 2 h. */
export const RETRY_DELAYS_MINUTES = [1, 5, 30, 120] as const;

/** Délai avant la tentative suivante, après `attempts` tentatives ratées. */
export function retryDelayMs(attempts: number): number {
  const i = Math.min(Math.max(attempts, 1), RETRY_DELAYS_MINUTES.length) - 1;
  return RETRY_DELAYS_MINUTES[i]! * 60_000;
}

/** Une tâche « en_cours » depuis plus longtemps que ça est considérée comme abandonnée. */
export const STALE_LOCK_MS = 5 * 60_000;

/** Planifie une tâche. Renvoie null si une tâche avec la même `dedupeKey` existe déjà. */
export async function enqueue(db: Db, opts: EnqueueOptions): Promise<{ id: string } | null> {
  const rows = await db
    .insert(jobs)
    .values({
      type: opts.type,
      runAt: opts.runAt,
      payload: opts.payload ?? {},
      dedupeKey: opts.dedupeKey ?? null,
      appointmentId: opts.appointment?.id ?? null,
      appointmentStartsAt: opts.appointment?.startsAt ?? null,
      ...(opts.maxAttempts !== undefined ? { maxAttempts: opts.maxAttempts } : {}),
    })
    .onConflictDoNothing({ target: jobs.dedupeKey })
    .returning({ id: jobs.id });
  return rows[0] ?? null;
}

/**
 * Prend jusqu'à `limit` tâches dues et les passe « en_cours » (tentative + 1).
 * Dues = « a_faire » dont l'heure est passée, ou « en_cours » abandonnées depuis `staleMs`.
 */
export async function claimDueJobs(
  db: Db,
  opts: { now: Date; limit: number; staleMs?: number; /** Seulement ces types (script de vérification). */ types?: string[] },
): Promise<JobRow[]> {
  const staleBefore = new Date(opts.now.getTime() - (opts.staleMs ?? STALE_LOCK_MS));
  const due = db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        or(
          and(eq(jobs.status, 'a_faire'), lte(jobs.runAt, opts.now)),
          and(eq(jobs.status, 'en_cours'), lt(jobs.lockedAt, staleBefore)),
        ),
        opts.types ? inArray(jobs.type, opts.types) : undefined,
      ),
    )
    .orderBy(asc(jobs.runAt))
    .limit(opts.limit)
    .for('update', { skipLocked: true });

  return db
    .update(jobs)
    .set({ status: 'en_cours', lockedAt: opts.now, attempts: sql`${jobs.attempts} + 1` })
    .where(inArray(jobs.id, due))
    .returning();
}
