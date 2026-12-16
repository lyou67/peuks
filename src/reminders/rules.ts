/**
 * Règles pures (sans base, sans horloge cachée) des rappels, de l'annulation tardive et des
 * plages de la liste d'attente. Testées à part (test/reminder-rules.test.ts).
 */
import { addDays, isoWeekday, parisDate, parisDateTime, timeToMinutes } from '../agenda/time.js';

/** Réglages de la règle métier (variables d'environnement, voir config.ts). */
export interface Policy {
  /** Annulation du client à moins de N heures du RDV = « tardive » (LATE_CANCEL_HOURS). */
  lateCancelHours: number;
  /** Validité d'une offre de place libérée, en minutes (WAITLIST_OFFER_MINUTES). */
  waitlistOfferMinutes: number;
  /** Personnes prévenues en même temps par vague (WAITLIST_WAVE_SIZE). */
  waitlistWaveSize: number;
  /** La 2e vague ne part que si le créneau commence dans plus de N minutes. */
  secondWaveMinNoticeMinutes: number;
  /** Le message de 10h n'a de sens que si le RDV commence au moins N minutes après l'heure limite. */
  morningGapMinutes: number;
  /** Attente avant d'envoyer les alertes de retard : les clics rapprochés ne font qu'un message (DELAY_GROUPING_SECONDS). */
  delayGroupingSeconds: number;
  /** « T'es à l'heure ? » : au plus une fois toutes les N minutes, et pas après un clic de retard de moins de N minutes (DELAY_CHECKIN_INTERVAL_MINUTES). */
  delayCheckinIntervalMinutes: number;
  /** Retard d'un client : sans décision du barber après N minutes, la place est gardée (CLIENT_LATE_TIMEOUT_MINUTES). */
  clientLateTimeoutMinutes: number;
}

export const DEFAULT_POLICY: Policy = {
  lateCancelHours: 3,
  waitlistOfferMinutes: 30,
  waitlistWaveSize: 3,
  secondWaveMinNoticeMinutes: 120,
  morningGapMinutes: 60,
  delayGroupingSeconds: 120,
  delayCheckinIntervalMinutes: 120,
  clientLateTimeoutMinutes: 5,
};

const HOUR_MS = 60 * 60_000;

/** Habitué fiable : 5 RDV honorés au moins, aucune annulation tardive (lapins compris). */
export const RELIABLE_HONORED_COUNT = 5;

export function isReliableRegular(client: { honoredCount: number; lateCancelCount: number }): boolean {
  return client.honoredCount >= RELIABLE_HONORED_COUNT && client.lateCancelCount === 0;
}

/** Annulation tardive : le client annule à moins de `lateCancelHours` heures du RDV. */
export function isLateCancel(startsAt: Date, now: Date, lateCancelHours: number): boolean {
  return startsAt.getTime() - now.getTime() < lateCancelHours * HOUR_MS;
}

export type ReminderReason =
  | 'salon_force'
  | 'client_pas_habitue'
  | 'vendredi_samedi'
  | 'tres_demande'
  | 'lundi_dimanche'
  | 'habitue_fiable_semaine';

/**
 * Faut-il envoyer le rappel de la veille ? Évalué AU MOMENT DE L'ENVOI (pas à la planification) :
 * le client a pu devenir habitué, ou la liste d'attente se remplir, entre-temps.
 *
 * - le salon peut forcer le rappel pour tout le monde ;
 * - nouveaux clients et clients pas encore fiables : toujours ;
 * - vendredi et samedi : toujours ;
 * - créneau très demandé (liste d'attente non vide sur la plage du RDV) : toujours ;
 * - habitué fiable : pas de rappel du mardi au jeudi (lundi et dimanche : rappel).
 */
export function reminderDecision(opts: {
  startsAt: Date;
  client: { honoredCount: number; lateCancelCount: number };
  remindEveryone: boolean;
  veryRequested: boolean;
}): { send: boolean; reason: ReminderReason } {
  const weekday = isoWeekday(parisDate(opts.startsAt));
  if (opts.remindEveryone) return { send: true, reason: 'salon_force' };
  if (!isReliableRegular(opts.client)) return { send: true, reason: 'client_pas_habitue' };
  if (weekday === 5 || weekday === 6) return { send: true, reason: 'vendredi_samedi' };
  if (opts.veryRequested) return { send: true, reason: 'tres_demande' };
  if (weekday >= 2 && weekday <= 4) return { send: false, reason: 'habitue_fiable_semaine' };
  return { send: true, reason: 'lundi_dimanche' };
}

const minutesOf = (hhmm: string) => timeToMinutes(hhmm);

/** Heure d'envoi du rappel : la veille du RDV à `reminderTime` (heure de Paris, changement d'heure géré). */
export function reminderSendTime(startsAt: Date, reminderTime: string): Date {
  return parisDateTime(addDays(parisDate(startsAt), -1), minutesOf(reminderTime));
}

/** Heure d'envoi du message du matin : le jour du RDV à `morningTime`. */
export function morningSendTime(startsAt: Date, morningTime: string): Date {
  return parisDateTime(parisDate(startsAt), minutesOf(morningTime));
}

/** Heure limite du message du matin : le jour du RDV à `deadline`. */
export function morningDeadline(startsAt: Date, deadline: string): Date {
  return parisDateTime(parisDate(startsAt), minutesOf(deadline));
}

/** Le message du matin (et la libération) ont-ils un sens pour ce RDV ? Il faut laisser du temps après l'heure limite. */
export function morningApplies(startsAt: Date, deadline: string, gapMinutes: number): boolean {
  return startsAt.getTime() >= morningDeadline(startsAt, deadline).getTime() + gapMinutes * 60_000;
}

/** Annulation d'un RDV à la 24e heure : un « lapin » ne peut plus être posé après ce délai. */
export const ATTENDANCE_WINDOW_MS = 24 * HOUR_MS;

// ---------------------------------------------------------------------------
// Plages de la liste d'attente
// ---------------------------------------------------------------------------

export const PLAGES = {
  m: { label: 'Matin', fromMinutes: 0, toMinutes: 12 * 60 },
  a: { label: 'Après-midi', fromMinutes: 12 * 60, toMinutes: 17 * 60 },
  s: { label: 'Soir', fromMinutes: 17 * 60, toMinutes: 24 * 60 },
} as const;

export type PlageKey = keyof typeof PLAGES;
export const PLAGE_KEYS = Object.keys(PLAGES) as PlageKey[];
export const isPlageKey = (k: string): k is PlageKey => k in PLAGES;

/** Bornes (instants) d'une plage d'un jour local. */
export function plageRange(date: string, key: PlageKey): { from: Date; to: Date } {
  const p = PLAGES[key];
  return {
    from: parisDateTime(date, p.fromMinutes),
    to: p.toMinutes >= 24 * 60 ? parisDateTime(addDays(date, 1), 0) : parisDateTime(date, p.toMinutes),
  };
}
