/**
 * Calcul des créneaux libres. Fonctions « pures » : pas de base de données, pas d'horloge
 * cachée. On leur donne tout (horaires, périodes occupées, durée, heure actuelle) et elles
 * rendent la liste. C'est ce qui permet de les tester à fond.
 */
import { addDays, isoWeekday, parisDateTime, timeToMinutes } from './time.js';

/** Combien de jours on propose dans la liste des jours. */
export const DAYS_SHOWN = 7;
/** Jusqu'où on cherche ces jours (en jours de calendrier à partir d'aujourd'hui). */
export const HORIZON_DAYS = 30;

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

/**
 * Débuts des créneaux libres d'un jour (date locale Paris), dans l'ordre.
 * Un créneau est libre s'il tient entièrement dans une plage, ne chevauche aucune période
 * occupée, et ne commence pas avant `notBefore`.
 */
export function computeDaySlots(date: string, rules: SlotRules): Date[] {
  const duration = rules.durationMinutes * 60_000;
  const step = rules.stepMinutes * 60_000;
  if (duration <= 0 || step <= 0) throw new Error('Durée et écart des créneaux doivent être positifs');
  const notBefore = rules.notBefore.getTime();
  const busy = rules.busy.map((b) => [b.start.getTime(), b.end.getTime()] as const);

  const slots: Date[] = [];
  for (const [startMin, endMin] of rangesForDay(rules.workingHours, isoWeekday(date))) {
    // On avance en temps réel (UTC) : le jour du changement d'heure, 1h → 4h ne dure que 2 h.
    const end = parisDateTime(date, endMin).getTime();
    for (let t = parisDateTime(date, startMin).getTime(); t + duration <= end; t += step) {
      if (t < notBefore) continue;
      const tEnd = t + duration;
      if (busy.some(([bStart, bEnd]) => t < bEnd && tEnd > bStart)) continue;
      slots.push(new Date(t));
    }
  }
  return slots;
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
