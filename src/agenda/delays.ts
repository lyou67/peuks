/**
 * Retards du barber (CLAUDE.md §4.5) : boutons +10, +20, −10, « À l'heure ».
 *
 * Modèle : au moment du clic, on repère le RDV « en cours ou prochain » d'après les heures
 * DÉCALÉES (un RDV de 14h30 qui ne passe qu'à 15h30 n'est pas fini à 15h10). C'est l'ancre.
 * - L'ancre est décalée de D minutes ; on enregistre D, l'ancre et son heure prévue.
 * - Les suivants s'enchaînent : un RDV commence au plus tôt à son heure, au plus tôt à la fin
 *   (décalée) du précédent. Un trou dans le planning absorbe donc le retard : les clients après
 *   le trou ne sont pas décalés.
 * - Au clic suivant, on repart du retard RÉEL de la nouvelle ancre (0 si une pause l'a absorbé),
 *   pas du chiffre affiché le matin.
 * - Un client en retard accepté par son barber (§4.6) n'est pas attendu avant son heure + son
 *   retard ; « Il passe après le suivant » le déplace derrière ce RDV dans l'ordre de passage.
 * - Seuls les clients décalés de PLUS de 10 min par rapport à la dernière heure qu'on leur a donnée
 *   sont à prévenir. Un client déjà prévenu n'est jamais rappelé pour venir plus tôt ; au plus,
 *   « tu peux venir à … si t'es dispo ».
 * - On ne lit que les RDV de CE barber : son retard ne touche jamais les clients d'un autre.
 *
 * Chaque changement de la cascade augmente `revision` et planifie les alertes après un délai de
 * regroupement : +10 puis +10 ne font qu'un seul message (voir src/delays/alerts.ts).
 */
import { and, asc, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { appointments, barberDelayEvents, barberDelays } from '../db/schema.js';
import { enqueue } from '../jobs/queue.js';
import { DEFAULT_POLICY } from '../reminders/rules.js';
import { BUSY_STATUSES } from './availability.js';
import { addDays, parisDate, parisDateTime } from './time.js';

/** Au-delà de ce décalage (strictement), le client est prévenu de sa nouvelle heure. */
export const NOTICE_THRESHOLD_MINUTES = 10;

/** Tâche qui prévient les clients après un changement de la cascade (src/delays/alerts.ts). */
export const DELAY_ALERT_JOB = 'alerte_retard';

export type DelayKind = 'plus_10' | 'plus_20' | 'moins_10' | 'a_l_heure';
export const DELAY_KINDS: readonly DelayKind[] = ['plus_10', 'plus_20', 'moins_10', 'a_l_heure'];

export interface DelayAppt {
  id: string;
  startsAt: Date;
  endsAt: Date;
  /** Décalage déjà annoncé au client (la « dernière heure qu'on lui a donnée »). */
  notifiedShiftMinutes: number;
  /** Retard du client accepté par le barber : il n'est pas attendu avant son heure + N. */
  clientLateMinutes?: number;
  /** « Il passe après le suivant » : il est pris juste après ce RDV. */
  passAfterId?: string | null;
}

/** Ce que le barber a déclaré : D minutes de retard, à partir de tel RDV. */
export interface DelayState {
  minutes: number;
  anchorId: string | null;
  /** Heure PRÉVUE de l'ancre (sert de repère si ce RDV est annulé ou déplacé depuis). */
  anchorStartsAt: Date | null;
}

export const NO_DELAY: DelayState = { minutes: 0, anchorId: null, anchorStartsAt: null };

export interface Shift {
  id: string;
  /** Décalage en minutes (0 = à l'heure). */
  shiftMinutes: number;
  newStartsAt: Date;
  newEndsAt: Date;
  /** Décalé de plus de 10 min par rapport à la dernière heure donnée, et pas encore passé. */
  needsNotice: boolean;
  /** Déjà prévenu d'un décalage plus grand : on peut lui dire qu'il PEUT venir plus tôt. */
  canComeEarlierAt: Date | null;
}

const MIN = 60_000;

/** Ordre de passage : par heure prévue, sauf les clients qui passent « après le suivant ». */
export function servingOrder(appts: DelayAppt[]): DelayAppt[] {
  const order = [...appts].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  for (const late of order.filter((a) => a.passAfterId)) {
    const from = order.indexOf(late);
    const target = order.findIndex((a) => a.id === late.passAfterId);
    if (target <= from) continue; // RDV visé annulé, ou déjà avant lui : rien à déplacer
    order.splice(from, 1);
    order.splice(target, 0, late);
  }
  return order;
}

function anchorIndex(order: DelayAppt[], state: DelayState): number {
  if (state.minutes <= 0 || !state.anchorStartsAt) return -1;
  const t = state.anchorStartsAt.getTime();
  const same = order.findIndex((a) => a.id === state.anchorId && a.startsAt.getTime() === t);
  return same !== -1 ? same : order.findIndex((a) => a.startsAt.getTime() >= t);
}

/**
 * Heure de passage estimée de chaque RDV (dans l'ordre de passage), pour les RDV actifs de CE
 * barber et de CE jour, vue à l'instant `now`.
 */
export function computeShifts(appts: DelayAppt[], state: DelayState, now: Date): Shift[] {
  const order = servingOrder(appts);
  const anchor = anchorIndex(order, state);
  const freeAt = anchor === -1 ? -Infinity : state.anchorStartsAt!.getTime() + state.minutes * MIN;
  let prevNewEnd = -Infinity;
  return order.map((a, i) => {
    const start = a.startsAt.getTime();
    let newStart = Math.max(start + (a.clientLateMinutes ?? 0) * MIN, prevNewEnd);
    if (anchor !== -1 && i >= anchor) newStart = Math.max(newStart, freeAt);
    const newEnd = newStart + (a.endsAt.getTime() - start);
    prevNewEnd = newEnd;
    const shift = Math.round((newStart - start) / MIN);
    const notified = a.notifiedShiftMinutes;
    // Tant que la dernière heure donnée n'est pas arrivée, le client peut encore être prévenu.
    const stillExpected = start + notified * MIN > now.getTime();
    return {
      id: a.id,
      shiftMinutes: shift,
      newStartsAt: new Date(newStart),
      newEndsAt: new Date(newEnd),
      needsNotice: stillExpected && shift - notified > NOTICE_THRESHOLD_MINUTES,
      canComeEarlierAt: notified > NOTICE_THRESHOLD_MINUTES && shift < notified && newStart > now.getTime() ? new Date(newStart) : null,
    };
  });
}

/** Le RDV en cours à `now` (heures décalées), ou le prochain. null s'il n'en reste aucun. */
export function currentOrNext(shifts: Shift[], now: Date): Shift | null {
  return shifts.find((s) => s.newEndsAt.getTime() > now.getTime()) ?? null;
}

/** Retard réel à l'instant `now`. 0 s'il n'y a plus de RDV, ou si un trou l'a absorbé. */
export function effectiveDelay(appts: DelayAppt[], state: DelayState, now: Date): number {
  return currentOrNext(computeShifts(appts, state, now), now)?.shiftMinutes ?? 0;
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

/** RDV actifs d'un barber un jour donné (date locale), triés par heure prévue. */
export async function loadDayAppts(db: Db, barberId: string, day: string): Promise<DelayAppt[]> {
  return db
    .select({
      id: appointments.id,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      notifiedShiftMinutes: appointments.notifiedShiftMinutes,
      clientLateMinutes: sql<number>`case when ${appointments.clientLateDecision} in ('je_le_prends', 'apres_le_suivant')
        then coalesce(${appointments.clientLateMinutes}, 0) else 0 end`.mapWith(Number),
      passAfterId: appointments.passAfterAppointmentId,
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
  /** Numéro du dernier changement de la cascade ce jour-là (0 = aucun). */
  revision: number;
}

export async function loadDayDelay(db: Db, barberId: string, day: string, now: Date): Promise<DayDelay> {
  const [row] = await db
    .select()
    .from(barberDelays)
    .where(and(eq(barberDelays.barberId, barberId), eq(barberDelays.day, day)));
  const appts = await loadDayAppts(db, barberId, day);
  let state: DelayState = row
    ? { minutes: row.cumulativeMinutes, anchorId: row.anchorAppointmentId, anchorStartsAt: row.anchorStartsAt }
    : NO_DELAY;
  if (row && state.minutes > 0 && !state.anchorStartsAt) {
    // Retard déclaré avant l'étape 4C : pas d'ancre enregistrée, on la déduit de l'heure du clic.
    const first = appts.find((a) => a.endsAt.getTime() > row.updatedAt.getTime());
    state = { minutes: state.minutes, anchorId: first?.id ?? null, anchorStartsAt: first?.startsAt ?? null };
  }
  const shifts = computeShifts(appts, state, now);
  return {
    declaredMinutes: row?.cumulativeMinutes ?? 0,
    declaredAt: row?.updatedAt ?? null,
    currentMinutes: currentOrNext(shifts, now)?.shiftMinutes ?? 0,
    shifts,
    revision: row?.revision ?? 0,
  };
}

export interface CascadeOptions {
  /** Délai de regroupement avant d'envoyer les alertes (DELAY_GROUPING_SECONDS). */
  groupingSeconds?: number;
}

async function planAlerts(db: Db, opts: { barberId: string; day: string; revision: number; now: Date } & CascadeOptions): Promise<void> {
  const seconds = opts.groupingSeconds ?? DEFAULT_POLICY.delayGroupingSeconds;
  await enqueue(db, {
    type: DELAY_ALERT_JOB,
    runAt: new Date(opts.now.getTime() + seconds * 1000),
    payload: { barberId: opts.barberId, day: opts.day, revision: opts.revision },
    dedupeKey: `alerte_retard:${opts.barberId}:${opts.day}:${opts.revision}`,
  });
}

/**
 * La cascade d'un barber a changé sans clic de retard (décision sur le retard d'un client) :
 * on note le changement et on planifie les alertes.
 */
export async function touchCascade(db: Db, opts: { barberId: string; day: string; now: Date } & CascadeOptions): Promise<void> {
  const [row] = await db
    .insert(barberDelays)
    .values({ barberId: opts.barberId, day: opts.day, revision: 1, updatedAt: opts.now })
    .onConflictDoUpdate({
      target: [barberDelays.barberId, barberDelays.day],
      // `updated_at` reste celui du dernier clic de retard : il sert d'ancre aux retards d'avant 4C.
      set: { revision: sql`${barberDelays.revision} + 1` },
    })
    .returning({ revision: barberDelays.revision });
  await planAlerts(db, { ...opts, revision: row!.revision });
}

/**
 * Clic sur un bouton de retard, depuis l'écran ou depuis « T'es à l'heure ? » (aujourd'hui
 * seulement). Renvoie le nouveau retard. Deux clics simultanés passent l'un après l'autre.
 */
export async function pressDelay(
  db: Db,
  opts: { barberId: string; kind: DelayKind; now: Date; fromCheckin?: boolean } & CascadeOptions,
): Promise<number> {
  const day = parisDate(opts.now);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`retard:${opts.barberId}`}))`);
    const before = await loadDayDelay(tx, opts.barberId, day, opts.now);
    const anchor = currentOrNext(before.shifts, opts.now);
    const after = applyDelayKind(anchor?.shiftMinutes ?? 0, opts.kind);
    const anchorAppt = anchor ? (await loadDayAppts(tx, opts.barberId, day)).find((a) => a.id === anchor.id) : undefined;
    const values = {
      cumulativeMinutes: after,
      anchorAppointmentId: anchorAppt?.id ?? null,
      anchorStartsAt: anchorAppt?.startsAt ?? null,
      updatedAt: opts.now,
    };
    const [row] = await tx
      .insert(barberDelays)
      .values({ barberId: opts.barberId, day, revision: 1, ...values })
      .onConflictDoUpdate({
        target: [barberDelays.barberId, barberDelays.day],
        set: { ...values, revision: sql`${barberDelays.revision} + 1` },
      })
      .returning({ id: barberDelays.id, revision: barberDelays.revision });
    if (!row) throw new Error('Enregistrement du retard impossible');
    await tx.insert(barberDelayEvents).values({
      barberDelayId: row.id,
      kind: opts.kind,
      cumulativeAfter: after,
      fromCheckin: opts.fromCheckin ?? false,
      createdAt: opts.now,
    });
    await planAlerts(tx, { ...opts, day, revision: row.revision });
    return after;
  });
}

/**
 * Le client a été prévenu de sa nouvelle heure (message parti, ou case « prévenu » cochée par le
 * barber). On enregistre le décalage annoncé, qui ne redescend jamais.
 */
export async function recordNotifiedShift(db: Db, appointmentId: string, shiftMinutes: number): Promise<void> {
  await db
    .update(appointments)
    .set({
      notifiedShiftMinutes: sql`greatest(${appointments.notifiedShiftMinutes}, ${shiftMinutes}::int)`,
      updatedAt: sql`now()`,
    })
    .where(eq(appointments.id, appointmentId));
}

/** Case « prévenu » de l'écran. Refusée si ce client n'est pas à prévenir. */
export async function markDelayNotified(
  db: Db,
  opts: { barberId: string; appointmentId: string; now: Date },
): Promise<boolean> {
  const delay = await loadDayDelay(db, opts.barberId, parisDate(opts.now), opts.now);
  const shift = delay.shifts.find((s) => s.id === opts.appointmentId);
  if (!shift?.needsNotice) return false;
  await recordNotifiedShift(db, opts.appointmentId, shift.shiftMinutes);
  return true;
}
