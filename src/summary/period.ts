/**
 * Semaine du bilan : du dimanche 20h (compris) au dimanche 20h suivant (exclu), heure de Paris.
 * Les semaines se touchent : tout ce qui arrive tombe dans un bilan et un seul. La semaine du
 * changement d'heure dure 167 h ou 169 h.
 *
 * L'heure d'ENVOI est réglable par salon (20h à 23h30) ; la période, elle, ne bouge pas.
 */
import { addDays, isoWeekday, parisDate, parisDateTime, timeToMinutes } from '../agenda/time.js';

export const CUTOFF_MINUTES = 20 * 60;

/** Au-delà de ce délai après l'heure d'envoi (serveur en panne…), le bilan de la semaine ne part plus. */
export const SEND_WINDOW_MS = 15 * 60 * 60_000;

export interface Period {
  from: Date;
  to: Date;
}

/** La semaine qui se ferme ce dimanche-là (date locale « 2026-12-20 »). */
export function periodEndingOn(sunday: string): Period {
  if (isoWeekday(sunday) !== 7) throw new Error(`${sunday} n'est pas un dimanche`);
  return { from: parisDateTime(addDays(sunday, -7), CUTOFF_MINUTES), to: parisDateTime(sunday, CUTOFF_MINUTES) };
}

/** Dernier dimanche (date locale) dont l'heure `minutes` est passée. */
export function lastSundayAt(now: Date, minutes: number): string {
  const today = parisDate(now);
  const sunday = addDays(today, -(isoWeekday(today) % 7));
  return parisDateTime(sunday, minutes) <= now ? sunday : addDays(sunday, -7);
}

/** Le dimanche qui fermera la semaine en cours. */
export function currentSunday(now: Date): string {
  return addDays(lastSundayAt(now, CUTOFF_MINUTES), 7);
}

/** Le bilan à envoyer maintenant pour un salon réglé sur `summaryTime`, ou null si ce n'est pas l'heure. */
export function dueSunday(now: Date, summaryTime: string): string | null {
  const minutes = timeToMinutes(summaryTime);
  const sunday = lastSundayAt(now, minutes);
  return now.getTime() - parisDateTime(sunday, minutes).getTime() < SEND_WINDOW_MS ? sunday : null;
}
