/**
 * Lecture de l'agenda d'un barber en base, puis calcul des créneaux libres (slots.ts).
 */
import { and, eq, gt, inArray, lt, ne } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { appointments, timeBlocks, workingHours } from '../db/schema.js';
import { computeDaySlots, HORIZON_DAYS, listBookableDays, worksOn, type BookableDay, type Interval, type SlotRules } from './slots.js';
import { addDays, parisDate, parisDateTime } from './time.js';

/** Statuts qui occupent le créneau (les mêmes que la contrainte anti double réservation). */
export const BUSY_STATUSES = ['confirme', 'non_confirme', 'honore'] as const;

export interface BarberSettings {
  id: string;
  slotStepMinutes: number;
  minBookingNoticeMinutes: number;
}

interface Query {
  barber: BarberSettings;
  durationMinutes: number;
  now: Date;
  /** RDV en cours de modification : son créneau actuel compte comme libre. */
  ignoreAppointmentId?: string | null;
}

/** Charge horaires, blocages et RDV actifs entre deux dates locales (incluses) et prépare les règles. */
async function loadRulesAndBlocks(db: Db, q: Query, fromDate: string, toDate: string): Promise<{ rules: SlotRules; blocks: Interval[] }> {
  const from = parisDateTime(fromDate, 0);
  const to = parisDateTime(addDays(toDate, 1), 0);

  const [hours, blocks, appts] = await Promise.all([
    db
      .select({ weekday: workingHours.weekday, startTime: workingHours.startTime, endTime: workingHours.endTime })
      .from(workingHours)
      .where(eq(workingHours.barberId, q.barber.id)),
    db
      .select({ start: timeBlocks.startsAt, end: timeBlocks.endsAt })
      .from(timeBlocks)
      .where(and(eq(timeBlocks.barberId, q.barber.id), lt(timeBlocks.startsAt, to), gt(timeBlocks.endsAt, from))),
    db
      .select({ start: appointments.startsAt, end: appointments.endsAt })
      .from(appointments)
      .where(
        and(
          eq(appointments.barberId, q.barber.id),
          inArray(appointments.status, [...BUSY_STATUSES]),
          lt(appointments.startsAt, to),
          gt(appointments.endsAt, from),
          q.ignoreAppointmentId ? ne(appointments.id, q.ignoreAppointmentId) : undefined,
        ),
      ),
  ]);

  return {
    blocks,
    rules: {
      workingHours: hours,
      busy: [...blocks, ...appts],
      durationMinutes: q.durationMinutes,
      stepMinutes: q.barber.slotStepMinutes,
      notBefore: new Date(q.now.getTime() + q.barber.minBookingNoticeMinutes * 60_000),
    },
  };
}

async function loadRules(db: Db, q: Query, fromDate: string, toDate: string): Promise<SlotRules> {
  return (await loadRulesAndBlocks(db, q, fromDate, toDate)).rules;
}

/**
 * Jours COMPLETS : le barber travaille et il y aurait de la place sans les RDV déjà pris (ni jour
 * off, ni blocage, ni jour déjà fini). C'est là que la liste d'attente a un sens.
 */
export async function findFullDays(db: Db, q: Query, opts: { days?: number } = {}): Promise<string[]> {
  const days = opts.days ?? 14;
  const today = parisDate(q.now);
  const { rules, blocks } = await loadRulesAndBlocks(db, q, today, addDays(today, days - 1));
  const full: string[] = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(today, i);
    if (!worksOn(rules.workingHours, date)) continue;
    if (computeDaySlots(date, rules).length > 0) continue;
    if (computeDaySlots(date, { ...rules, busy: blocks }).length > 0) full.push(date);
  }
  return full;
}

/** Les 7 prochains jours avec au moins un créneau libre pour cette durée. */
export async function findBookableDays(db: Db, q: Query): Promise<BookableDay[]> {
  const today = parisDate(q.now);
  const rules = await loadRules(db, q, today, addDays(today, HORIZON_DAYS - 1));
  return listBookableDays(today, rules);
}

/** Créneaux libres d'un jour donné (date locale). Vide si le jour est passé ou hors horizon. */
export async function findDaySlots(db: Db, q: Query, date: string): Promise<Date[]> {
  const today = parisDate(q.now);
  if (date < today || date > addDays(today, HORIZON_DAYS - 1)) return [];
  const rules = await loadRules(db, q, date, date);
  return computeDaySlots(date, rules);
}

/**
 * Ce début de créneau est-il toujours proposable ? (dans les horaires, sur la grille, pas
 * bloqué, pas pris, assez loin dans le futur). Revérifié au moment du « Oui ».
 */
export async function isSlotAvailable(db: Db, q: Query, start: Date): Promise<boolean> {
  const slots = await findDaySlots(db, q, parisDate(start));
  return slots.some((s) => s.getTime() === start.getTime());
}
