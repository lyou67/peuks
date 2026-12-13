/**
 * Retards du barber (CLAUDE.md §4.5) : boutons +10, +20, −10, « À l'heure ».
 *
 * Modèle : le barber déclare « j'ai D minutes de retard » à l'instant T (son dernier clic).
 * - Le RDV en cours à T (ou le prochain, s'il n'y en a pas) est décalé de D.
 * - Les suivants s'enchaînent : un RDV commence au plus tôt à son heure, au plus tôt à la fin
 *   (décalée) du précédent. Un trou dans le planning absorbe donc le retard : les clients après
 *   le trou ne sont pas décalés.
 * - Au clic suivant, on repart du retard RÉEL à ce moment-là (0 si une pause l'a absorbé),
 *   pas du chiffre affiché le matin.
 * - Seuls les clients décalés de PLUS de 10 min sont à prévenir. Un client déjà prévenu n'est
 *   jamais rappelé pour venir plus tôt ; au plus, « tu peux venir à … si t'es dispo ».
 * - On ne lit que les RDV de CE barber : son retard ne touche jamais les clients d'un autre.
 *
 * À l'étape 3, rien ne part sur WhatsApp : l'écran montre qui prévenir et le barber le fait
 * lui-même (lien wa.me), puis coche « prévenu ». Les envois automatiques viendront à l'étape 4.
 */
import { and, asc, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { appointments, barberDelayEvents, barberDelays } from '../db/schema.js';
import { BUSY_STATUSES } from './availability.js';
import { addDays, parisDate, parisDateTime } from './time.js';

/** Au-delà de ce décalage (strictement), le client est prévenu de sa nouvelle heure. */
export const NOTICE_THRESHOLD_MINUTES = 10;

export type DelayKind = 'plus_10' | 'plus_20' | 'moins_10' | 'a_l_heure';
export const DELAY_KINDS: readonly DelayKind[] = ['plus_10', 'plus_20', 'moins_10', 'a_l_heure'];

export interface DelayAppt {
  id: string;
  startsAt: Date;
  endsAt: Date;
  notifiedShiftMinutes: number;
}

export interface Shift {
  id: string;
  /** Décalage en minutes (0 = à l'heure). */
  shiftMinutes: number;
  newStartsAt: Date;
  /** Décalé de plus de 10 min et pas encore prévenu de ce décalage. */
  needsNotice: boolean;
  /** Déjà prévenu d'un décalage plus grand : on peut lui dire qu'il PEUT venir plus tôt. */
  canComeEarlierAt: Date | null;
}

const MIN = 60_000;

/**
 * Décalage de chaque RDV (triés par heure, RDV actifs de ce barber et de ce jour seulement),
 * pour un retard `delayMinutes` déclaré à `declaredAt`, vu à l'instant `now`.
 */
export function computeShifts(appts: DelayAppt[], delayMinutes: number, declaredAt: Date, now: Date): Shift[] {
  const sorted = [...appts].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const anchor = sorted.findIndex((a) => a.endsAt.getTime() > declaredAt.getTime());
  let prevNewEnd = -Infinity;
  return sorted.map((a, i) => {
    let shift = 0;
    if (anchor !== -1 && i >= anchor && delayMinutes > 0) {
      const start = a.startsAt.getTime();
      const newStart = i === anchor ? start + delayMinutes * MIN : Math.max(start, prevNewEnd);
      shift = Math.round((newStart - start) / MIN);
      prevNewEnd = newStart + (a.endsAt.getTime() - start);
    }
    const upcoming = a.startsAt.getTime() > now.getTime();
    const newStartsAt = new Date(a.startsAt.getTime() + shift * MIN);
    return {
      id: a.id,
      shiftMinutes: shift,
      newStartsAt,
      needsNotice: upcoming && shift > NOTICE_THRESHOLD_MINUTES && shift > a.notifiedShiftMinutes,
      canComeEarlierAt:
        upcoming && a.notifiedShiftMinutes > NOTICE_THRESHOLD_MINUTES && shift < a.notifiedShiftMinutes ? newStartsAt : null,
    };
  });
}

/**
 * Retard réel à l'instant `now` : celui du RDV en cours (ou du prochain). 0 s'il n'y a plus de
 * RDV, ou si un trou l'a absorbé.
 */
export function effectiveDelay(appts: DelayAppt[], delayMinutes: number, declaredAt: Date, now: Date): number {
  const shifts = computeShifts(appts, delayMinutes, declaredAt, now);
  const sorted = [...appts].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const i = sorted.findIndex((a) => a.endsAt.getTime() > now.getTime());
  return i === -1 ? 0 : (shifts[i]?.shiftMinutes ?? 0);
}

/** Nouveau retard après un clic. Jamais négatif. */
export function applyDelayKind(current: number, kind: DelayKind): number {
  switch (kind) {
    case 'plus_10':
      return current + 10;
    case 'plus_20':
      return current + 20;
    case 'moins_10':
      return Math.max(0, current - 10);
    case 'a_l_heure':
      return 0;
  }
}

// ---------------------------------------------------------------------------
// Lecture / écriture en base
// ---------------------------------------------------------------------------

/** RDV actifs d'un barber un jour donné (date locale), triés. */
export async function loadDayAppts(db: Db, barberId: string, day: string): Promise<DelayAppt[]> {
  return db
    .select({
      id: appointments.id,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      notifiedShiftMinutes: appointments.notifiedShiftMinutes,
    })
    .from(appointments)
    .where(
      and(
        eq(appointments.barberId, barberId),
        inArray(appointments.status, [...BUSY_STATUSES]),
        lt(appointments.startsAt, parisDateTime(addDays(day, 1), 0)),
        gt(appointments.endsAt, parisDateTime(day, 0)),
      ),
    )
    .orderBy(asc(appointments.startsAt));
}

export interface DayDelay {
  /** Retard déclaré au dernier clic. */
  declaredMinutes: number;
  declaredAt: Date | null;
  /** Retard réel maintenant (0 si une pause l'a absorbé). */
  currentMinutes: number;
  shifts: Shift[];
}

export async function loadDayDelay(db: Db, barberId: string, day: string, now: Date): Promise<DayDelay> {
  const [row] = await db
    .select({ minutes: barberDelays.cumulativeMinutes, at: barberDelays.updatedAt })
    .from(barberDelays)
    .where(and(eq(barberDelays.barberId, barberId), eq(barberDelays.day, day)));
  const appts = await loadDayAppts(db, barberId, day);
  const minutes = row?.minutes ?? 0;
  const at = row?.at ?? now;
  return {
    declaredMinutes: minutes,
    declaredAt: row?.at ?? null,
    currentMinutes: effectiveDelay(appts, minutes, at, now),
    shifts: computeShifts(appts, minutes, at, now),
  };
}

/** Clic sur un bouton de retard (aujourd'hui seulement). Renvoie le nouveau retard. */
export async function pressDelay(db: Db, opts: { barberId: string; kind: DelayKind; now: Date }): Promise<number> {
  const day = parisDate(opts.now);
  const before = await loadDayDelay(db, opts.barberId, day, opts.now);
  const after = applyDelayKind(before.currentMinutes, opts.kind);
  await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(barberDelays)
      .values({ barberId: opts.barberId, day, cumulativeMinutes: after, updatedAt: opts.now })
      .onConflictDoUpdate({
        target: [barberDelays.barberId, barberDelays.day],
        set: { cumulativeMinutes: after, updatedAt: opts.now },
      })
      .returning({ id: barberDelays.id });
    if (!row) throw new Error('Enregistrement du retard impossible');
    await tx.insert(barberDelayEvents).values({ barberDelayId: row.id, kind: opts.kind, cumulativeAfter: after });
  });
  return after;
}

/**
 * Le barber a prévenu le client de sa nouvelle heure (case « prévenu »). On enregistre le
 * décalage annoncé, qui ne redescend jamais. Refusé si ce client n'est pas à prévenir.
 */
export async function markDelayNotified(
  db: Db,
  opts: { barberId: string; appointmentId: string; now: Date },
): Promise<boolean> {
  const delay = await loadDayDelay(db, opts.barberId, parisDate(opts.now), opts.now);
  const shift = delay.shifts.find((s) => s.id === opts.appointmentId);
  if (!shift?.needsNotice) return false;
  await db
    .update(appointments)
    .set({
      notifiedShiftMinutes: sql`greatest(${appointments.notifiedShiftMinutes}, ${shift.shiftMinutes})`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(appointments.id, opts.appointmentId), eq(appointments.barberId, opts.barberId)));
  return true;
}
