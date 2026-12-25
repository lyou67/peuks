/**
 * Calcul des créneaux libres. Fonctions « pures » : pas de base de données, pas d'horloge
 * cachée, rien de l'affichage. On leur donne tout (horaires, périodes occupées, durée, heure
 * actuelle) et elles rendent la liste. C'est ce qui permet de les tester à fond, et de les réutiliser.
 *
 * Deux questions différentes, à ne pas mélanger :
 * - « quelles heures PROPOSER ? » (computeDaySlots, suggestSlots) : grille, créneaux collés, pas de
 *   petit trou ;
 * - « cette heure est-elle LIBRE ? » (isFree) : au « Oui » et à « Je la prends ». Aucune préférence,
 *   sinon on répondrait « déjà pris » à un créneau libre.
 */
import { addDays, isoWeekday, parisDate, parisDateTime, timeToMinutes } from './time.js';

/** Combien de jours on propose dans la liste des jours. */
export const DAYS_SHOWN = 7;
/** Jusqu'où on cherche ces jours (en jours de calendrier à partir d'aujourd'hui). */
export const HORIZON_DAYS = 30;

const MIN = 60_000;
/** Les heures hors grille (collées à un RDV) sont arrondies à 5 min. */
const ROUNDING = 5 * MIN;

export interface Interval {
  start: Date;
  end: Date;
}

/** Une plage de travail récurrente (table working_hours). */
export interface WorkingRange {
  weekday: number;
  startTime: string;
  endTime: string;
}

export interface SlotRules {
  /** Toutes les plages de travail du barber (tous jours confondus). */
  workingHours: WorkingRange[];
  /** Périodes occupées : créneaux bloqués, jours off, imprévus, RDV actifs. */
  busy: Interval[];
  durationMinutes: number;
  /** Écart entre deux créneaux proposés, compté depuis le début de chaque plage. */
  stepMinutes: number;
  /** Aucun créneau ne commence avant cet instant (maintenant + délai minimum). */
  notBefore: Date;
  /** Sa plus courte prestation : un trou plus petit ne servira à personne. Absent : pas de règle. */
  minServiceMinutes?: number;
}

export interface DaySlot {
  start: Date;
  /** Collé à un RDV, un blocage, une pause ou l'ouverture : à proposer en premier. */
  touching: boolean;
}

/**
 * Plages du jour en minutes depuis minuit, triées, et fusionnées quand elles se touchent
 * (10h-13h + 13h-19h = 10h-19h : une prestation peut alors passer 13h).
 */
function rangesForDay(workingHours: WorkingRange[], weekday: number): [number, number][] {
  const ranges = workingHours
    .filter((r) => r.weekday === weekday)
    .map((r): [number, number] => [timeToMinutes(r.startTime), timeToMinutes(r.endTime)])
    .filter(([s, e]) => s < e)
    .sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

/** Le barber travaille-t-il ce jour-là (au moins une plage) ? */
export function worksOn(workingHours: WorkingRange[], date: string): boolean {
  return rangesForDay(workingHours, isoWeekday(date)).length > 0;
}

/** Une plage de travail du jour, en instants réels. */
function dayRanges(date: string, workingHours: WorkingRange[]): { open: number; close: number }[] {
  return rangesForDay(workingHours, isoWeekday(date)).map(([s, e]) => ({
    open: parisDateTime(date, s).getTime(),
    close: parisDateTime(date, e).getTime(),
  }));
}

interface Gap {
  from: number;
  to: number;
  /** Se terminer pile à la fin, c'est se coller à un RDV ou à une pause (pas à la fermeture). */
  endTouches: boolean;
}

/** Les moments libres d'une plage, entre les périodes occupées. */
function freeGaps(range: { open: number; close: number }, busy: (readonly [number, number])[], pauseAfter: boolean): Gap[] {
  const inside = busy.filter(([s, e]) => s < range.close && e > range.open).sort((a, b) => a[0] - b[0]);
  const gaps: Gap[] = [];
  let from = range.open;
  for (const [start, end] of inside) {
    if (start > from) gaps.push({ from, to: start, endTouches: true });
    from = Math.max(from, end);
  }
  if (from < range.close) gaps.push({ from, to: range.close, endTouches: pauseAfter });
  return gaps;
}

/**
 * Les créneaux à proposer un jour donné (date locale Paris), dans l'ordre. Ce sont les heures de la
 * grille du barber, plus celles qui collent à un RDV, une pause ou l'ouverture (arrondies à 5 min).
 * On écarte ceux qui laisseraient un trou plus court que sa plus courte prestation, sauf s'il n'y a
 * rien d'autre ce jour-là : la règle ne rend jamais une journée « complète ».
 */
export function computeDaySlotDetails(date: string, rules: SlotRules): DaySlot[] {
  const duration = rules.durationMinutes * MIN;
  const step = rules.stepMinutes * MIN;
  if (duration <= 0 || step <= 0) throw new Error('Durée et écart des créneaux doivent être positifs');
  const notBefore = rules.notBefore.getTime();
  const smallest = (rules.minServiceMinutes ?? 0) * MIN;
  const busy = rules.busy.map((b) => [b.start.getTime(), b.end.getTime()] as const);
  const ranges = dayRanges(date, rules.workingHours);

  const found = new Map<number, { touching: boolean; leavesHole: boolean }>();
  for (const [i, range] of ranges.entries()) {
    for (const gap of freeGaps(range, busy, i < ranges.length - 1)) {
      const afterStart = Math.ceil(gap.from / ROUNDING) * ROUNDING;
      const beforeEnd = Math.floor((gap.to - duration) / ROUNDING) * ROUNDING;
      const candidates = [afterStart, ...(gap.endTouches ? [beforeEnd] : [])];
      // La grille, en temps réel (UTC) : le jour du changement d'heure, 1h → 4h ne dure que 2 h.
      for (let t = range.open + Math.ceil((gap.from - range.open) / step) * step; t + duration <= gap.to; t += step) {
        candidates.push(t);
      }
      for (const t of candidates) {
        if (t < gap.from || t + duration > gap.to || t < notBefore) continue;
        // Un trou de moins de 5 min vient de l'arrondi. Avant une heure déjà passée, rien à sauver.
        const useless = (length: number) => length >= ROUNDING && length < smallest;
        const leavesHole = (gap.from >= notBefore && useless(t - gap.from)) || useless(gap.to - t - duration);
        const touching = t === afterStart || (gap.endTouches && t === beforeEnd);
        found.set(t, { touching, leavesHole });
      }
    }
  }

  const all = [...found.entries()].sort(([a], [b]) => a - b);
  const clean = all.filter(([, s]) => !s.leavesHole);
  return (clean.length > 0 ? clean : all).map(([t, s]) => ({ start: new Date(t), touching: s.touching }));
}

/** Débuts des créneaux à proposer un jour donné, dans l'ordre. */
export function computeDaySlots(date: string, rules: SlotRules): Date[] {
  return computeDaySlotDetails(date, rules).map((s) => s.start);
}

/**
 * La première liste montrée au client, `max` heures au plus : le premier créneau et ceux qui collent,
 * complétés par des heures rondes prises là où la liste a les plus grands vides.
 */
export function suggestSlots(slots: DaySlot[], max: number): Date[] {
  if (slots.length <= max) return slots.map((s) => s.start);
  const picked = slots.filter((s, i) => i === 0 || s.touching).slice(0, max).map((s) => s.start.getTime());
  // Paris est toujours à un nombre entier d'heures d'UTC : une heure ronde l'est aussi en UTC.
  const round = slots.map((s) => s.start.getTime()).filter((t) => t % (60 * MIN) === 0);
  const pool = round.length > 0 ? round : slots.map((s) => s.start.getTime());
  const distance = (t: number) => Math.min(...picked.map((p) => Math.abs(p - t)));
  while (picked.length < max) {
    const best = pool.reduce((a, b) => (distance(b) > distance(a) ? b : a));
    if (distance(best) === 0) break;
    picked.push(best);
  }
  return picked.sort((a, b) => a - b).map((t) => new Date(t));
}

/** Combien de RDV de cette durée tiennent encore parmi ces créneaux (des heures qui se chevauchent comptent une fois). */
export function countPlaces(slots: Date[], durationMinutes: number): number {
  let places = 0;
  let freeFrom = -Infinity;
  for (const slot of slots) {
    if (slot.getTime() < freeFrom) continue;
    places++;
    freeFrom = slot.getTime() + durationMinutes * MIN;
  }
  return places;
}

/**
 * Cette heure est-elle libre ? Dans les horaires, sur aucune période occupée, pas avant `notBefore`.
 * Ni grille ni préférence : une place annulée à 10h20 reste prenable.
 */
export function isFree(start: Date, rules: SlotRules): boolean {
  const from = start.getTime();
  const to = from + rules.durationMinutes * MIN;
  if (from < rules.notBefore.getTime()) return false;
  if (rules.busy.some((b) => from < b.end.getTime() && to > b.start.getTime())) return false;
  return dayRanges(parisDate(start), rules.workingHours).some((r) => from >= r.open && to <= r.close);
}

export interface BookableDay {
  /** Date locale Paris. */
  date: string;
  slots: Date[];
}

/**
 * Les prochains jours où il reste au moins un créneau, à partir de `fromDate` (inclus),
 * en cherchant sur `horizonDays` jours de calendrier. Un jour off ou complet n'apparaît pas.
 */
export function listBookableDays(
  fromDate: string,
  rules: SlotRules,
  opts: { maxDays?: number; horizonDays?: number } = {},
): BookableDay[] {
  const maxDays = opts.maxDays ?? DAYS_SHOWN;
  const horizon = opts.horizonDays ?? HORIZON_DAYS;
  const days: BookableDay[] = [];
  for (let i = 0; i < horizon && days.length < maxDays; i++) {
    const date = addDays(fromDate, i);
    if (!worksOn(rules.workingHours, date)) continue;
    const slots = computeDaySlots(date, rules);
    if (slots.length > 0) days.push({ date, slots });
  }
  return days;
}
