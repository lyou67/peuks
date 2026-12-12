/**
 * Heures de Paris, sans librairie : on s'appuie sur Intl, inclus dans Node.
 *
 * Règles :
 * - un INSTANT précis (début d'un RDV…) est un `Date` (UTC en base) ;
 * - une DATE LOCALE est une chaîne « 2026-12-19 » (jour à Paris) ;
 * - une HEURE LOCALE est une chaîne « 14:30 » (ou « 14:30:00 » telle que Postgres la renvoie).
 * On passe de l'un à l'autre uniquement ici. Les jours se comptent en dates de calendrier,
 * jamais en « +24 h » : le jour du changement d'heure dure 23 h ou 25 h.
 */

export const TIMEZONE = 'Europe/Paris';

const partsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: TIMEZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export interface ParisParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** Date et heure affichées à Paris pour cet instant. */
export function parisParts(instant: Date): ParisParts {
  const parts = partsFormatter.formatToParts(instant);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? NaN);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') % 24,
    minute: get('minute'),
    second: get('second'),
  };
}

/** Décalage de Paris par rapport à UTC à cet instant, en minutes : 60 l'hiver, 120 l'été. */
export function parisOffsetMinutes(instant: Date): number {
  const p = parisParts(instant);
  const asIfUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const wholeSeconds = Math.floor(instant.getTime() / 1000) * 1000;
  return Math.round((asIfUtc - wholeSeconds) / 60_000);
}

function parseDate(date: string): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`Date invalide (attendu AAAA-MM-JJ) : ${date}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** « 14:30 » ou « 14:30:00 » → minutes depuis minuit (870). « 24:00 » est accepté (fin de journée). */
export function timeToMinutes(time: string): number {
  const m = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(time);
  if (!m) throw new Error(`Heure invalide (attendu HH:MM) : ${time}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Instant correspondant à « telle date, telle heure, à Paris ».
 * Cas du changement d'heure (la nuit, jamais pendant des horaires de salon) :
 * une heure qui n'existe pas (2h30 fin mars) est décalée d'une heure plus tard ;
 * une heure qui existe deux fois (2h30 fin octobre) donne la seconde.
 */
export function parisDateTime(date: string, minutesOfDay: number): Date {
  const [y, m, d] = parseDate(date);
  const naive = Date.UTC(y, m - 1, d, 0, minutesOfDay);
  const first = naive - parisOffsetMinutes(new Date(naive)) * 60_000;
  return new Date(naive - parisOffsetMinutes(new Date(first)) * 60_000);
}

/** Date locale à Paris (« 2026-12-19 ») de cet instant. */
export function parisDate(instant: Date): string {
  const p = parisParts(instant);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Ajoute n jours de calendrier à une date locale. */
export function addDays(date: string, n: number): string {
  const [y, m, d] = parseDate(date);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Jour de la semaine ISO d'une date locale : 1 = lundi … 7 = dimanche. */
export function isoWeekday(date: string): number {
  const [y, m, d] = parseDate(date);
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = dimanche
  return js === 0 ? 7 : js;
}

/** Nombre de jours de calendrier entre deux dates locales (b − a). */
export function daysBetween(a: string, b: string): number {
  const [ya, ma, da] = parseDate(a);
  const [yb, mb, db] = parseDate(b);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86_400_000);
}
