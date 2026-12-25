/**
 * Lecture de l'agenda d'un barber en base, puis calcul des créneaux libres (slots.ts).
 */
import { and, eq, gt, inArray, lt, min } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { appointments, services, timeBlocks, workingHours } from '../db/schema.js';
import {
  computeDaySlotDetails,
  computeDaySlots,
  HORIZON_DAYS,
  isFree,
  listBookableDays,
  worksOn,
  type BookableDay,
  type DaySlot,
  type Interval,
  type SlotRules,
} from './slots.js';
import { addDays, parisDate, parisDateTime } from './time.js';

/** Statuts qui occupent le créneau (les mêmes que la contrainte anti double réservation). */
export const BUSY_STATUSES = ['confirme', 'non_confirme', 'honore'] as const;

export interface BarberSettings {
  id: string;
  slotStepMinutes: number;
  minBookingNoticeMinutes: number;
}

export interface Query {
  barber: BarberSettings;
  durationMinutes: number;
  now: Date;
  /** RDV en cours de modification : son créneau actuel compte comme libre. */
  ignoreAppointmentId?: string | null;
}

interface Agenda {
  rules: SlotRules;
  blocks: Interval[];
}

/**
 * Charge horaires, blocages et RDV actifs entre deux dates locales (incluses) et prépare les règles
 * de chaque barber : quatre requêtes en tout, quel que soit leur nombre.
 */
async function loadAgendas(db: Db, queries: Query[], fromDate: string, toDate: string): Promise<Agenda[]> {
  if (queries.length === 0) return [];
  const from = parisDateTime(fromDate, 0);
  const to = parisDateTime(addDays(toDate, 1), 0);
  const ids = [...new Set(queries.map((q) => q.barber.id))];

  const [hours, blocks, appts, shortest] = await Promise.all([
    db
      .select({ barberId: workingHours.barberId, weekday: workingHours.weekday, startTime: workingHours.startTime, endTime: workingHours.endTime })
      .from(workingHours)
      .where(inArray(workingHours.barberId, ids)),
    db
      .select({ barberId: timeBlocks.barberId, start: timeBlocks.startsAt, end: timeBlocks.endsAt })
      .from(timeBlocks)
      .where(and(inArray(timeBlocks.barberId, ids), lt(timeBlocks.startsAt, to), gt(timeBlocks.endsAt, from))),
    db
      .select({ id: appointments.id, barberId: appointments.barberId, start: appointments.startsAt, end: appointments.endsAt })
      .from(appointments)
      .where(
        and(
          inArray(appointments.barberId, ids),
          inArray(appointments.status, [...BUSY_STATUSES]),
          lt(appointments.startsAt, to),
          gt(appointments.endsAt, from),
        ),
      ),
    db
      .select({ barberId: services.barberId, minutes: min(services.durationMinutes) })
      .from(services)
      .where(and(inArray(services.barberId, ids), eq(services.active, true)))
      .groupBy(services.barberId),
  ]);

  return queries.map((q) => {
    const mine = <T extends { barberId: string }>(rows: T[]) => rows.filter((r) => r.barberId === q.barber.id);
    const blocked: Interval[] = mine(blocks);
    return {
      blocks: blocked,
      rules: {
        workingHours: mine(hours),
        busy: [...blocked, ...mine(appts).filter((a) => a.id !== q.ignoreAppointmentId)],
        durationMinutes: q.durationMinutes,
        stepMinutes: q.barber.slotStepMinutes,
        minServiceMinutes: mine(shortest)[0]?.minutes ?? undefined,
        notBefore: new Date(q.now.getTime() + q.barber.minBookingNoticeMinutes * 60_000),
      },
    };
  });
}

async function loadRules(db: Db, q: Query, fromDate: string, toDate: string): Promise<SlotRules> {
  return (await loadAgendas(db, [q], fromDate, toDate))[0]!.rules;
}

/** Les créneaux d'un jour pour plusieurs demandes, dans le même ordre. */
export async function findDaySlotsFor(db: Db, queries: Query[], date: string): Promise<DaySlot[][]> {
  return (await loadAgendas(db, queries, date, date)).map(({ rules }) => computeDaySlotDetails(date, rules));
}

export interface AgendaDay {
  /** Date locale Paris. */
  date: string;
  /** Vide : jour COMPLET (il travaille, et il y aurait de la place sans les RDV déjà pris). */
  slots: DaySlot[];
}

/**
 * Pour chaque demande, les jours où il reste de la place et les jours complets, à partir
 * d'aujourd'hui. Un jour off, bloqué ou déjà fini n'apparaît pas.
 */
export async function findAgendaDays(db: Db, queries: Query[], days = HORIZON_DAYS): Promise<AgendaDay[][]> {
  if (queries.length === 0) return [];
  const today = parisDate(queries[0]!.now);
  const agendas = await loadAgendas(db, queries, today, addDays(today, days - 1));
  return agendas.map(({ rules, blocks }) =>
    Array.from({ length: days }, (_, i) => addDays(today, i)).flatMap((date) => {
      if (!worksOn(rules.workingHours, date)) return [];
      const slots = computeDaySlotDetails(date, rules);
      return slots.length > 0 || computeDaySlots(date, { ...rules, busy: blocks }).length > 0 ? [{ date, slots }] : [];
    }),
  );
}

/** Jours COMPLETS des 14 prochains jours : c'est là que la liste d'attente a un sens. */
export async function findFullDays(db: Db, q: Query, opts: { days?: number } = {}): Promise<string[]> {
  const [days] = await findAgendaDays(db, [q], opts.days ?? 14);
  return days!.filter((d) => d.slots.length === 0).map((d) => d.date);
}

/** Les 7 prochains jours avec au moins un créneau libre pour cette durée. */
export async function findBookableDays(db: Db, q: Query): Promise<BookableDay[]> {
  const today = parisDate(q.now);
  const rules = await loadRules(db, q, today, addDays(today, HORIZON_DAYS - 1));
  return listBookableDays(today, rules);
}

/** Créneaux à proposer un jour donné (date locale), avec ceux qui collent. Vide hors horizon. */
export async function findDaySlotDetails(db: Db, q: Query, date: string): Promise<DaySlot[]> {
  const today = parisDate(q.now);
  if (date < today || date > addDays(today, HORIZON_DAYS - 1)) return [];
  const rules = await loadRules(db, q, date, date);
  return computeDaySlotDetails(date, rules);
}

/** Les mêmes, heures seulement. */
export async function findDaySlots(db: Db, q: Query, date: string): Promise<Date[]> {
  return (await findDaySlotDetails(db, q, date)).map((s) => s.start);
}

/**
 * Cette heure est-elle toujours prenable ? Dans les horaires, pas bloquée, pas prise, assez loin
 * dans le futur. Revérifié au moment du « Oui » et de « Je la prends ». La grille et la règle du
 * petit trou ne comptent pas ici : elles ne servent qu'à choisir quoi proposer.
 */
export async function isSlotAvailable(db: Db, q: Query, start: Date): Promise<boolean> {
  const date = parisDate(start);
  const today = parisDate(q.now);
  if (date < today || date > addDays(today, HORIZON_DAYS - 1)) return false;
  return isFree(start, await loadRules(db, q, date, date));
}
