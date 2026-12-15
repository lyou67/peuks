/**
 * Identifiants des boutons des rappels et des offres de la liste d'attente (renvoyés par Meta au
 * clic). Le RDV est repéré par son id ET son heure : un vieux rappel après un déplacement ne
 * confirme jamais le nouveau créneau.
 */
export const REMINDER_IDS = { viens: 'rv_ok:', annule: 'rv_no:', prendre: 'wl_take:' } as const;

export const reminderButtonIds = (appointmentId: string, startsAt: Date): [string, string] => [
  `${REMINDER_IDS.viens}${appointmentId}:${startsAt.getTime()}`,
  `${REMINDER_IDS.annule}${appointmentId}:${startsAt.getTime()}`,
];

/** « <rdv>:<heure en ms> » → ses deux morceaux (null si le format est faux). */
export function parseReminderArg(arg: string): { appointmentId: string; startsAtMs: number } | null {
  const m = /^([0-9a-f-]{36}):(\d{10,})$/i.exec(arg);
  return m ? { appointmentId: m[1]!, startsAtMs: Number(m[2]) } : null;
}

export const offerButtonId = (offerId: string) => `${REMINDER_IDS.prendre}${offerId}`;
