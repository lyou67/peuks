/**
 * « T'es à l'heure ? [Oui] [+10] [+20] » sur le WhatsApp perso du barber (CLAUDE.md §4.5).
 *
 * Une tâche périodique (toutes les 10 min) regarde chaque barber qui a enregistré son numéro perso.
 * Le message part seulement si TOUT est vrai :
 * - la vérification n'est pas coupée, et on est un de ses jours (vendredi et samedi par défaut) ;
 * - on est dans ses horaires de travail, hors créneau bloqué, jour off ou imprévu ;
 * - il a au moins un RDV qui commence dans l'heure qui vient ;
 * - il n'a pas touché à un bouton de retard depuis 2 h ;
 * - il n'a pas déjà reçu cette question depuis 2 h.
 *
 * Ses boutons ont le même effet que ceux de l'écran (« Oui » = « À l'heure »). Ils portent la date
 * d'envoi : seul le dernier message compte, une seule fois, et seulement le jour même.
 */
import { and, asc, eq, gt, inArray, isNotNull, isNull, like, lt, lte, max, or, sql } from 'drizzle-orm';
import { UPCOMING_STATUSES } from '../agenda/appointments.js';
import { pressDelay, type DelayKind } from '../agenda/delays.js';
import { isoWeekday, parisDate, parisDateTime, parisParts, timeToMinutes } from '../agenda/time.js';
import type { Clock } from '../clock.js';
import type { Db } from '../db/client.js';
import { appointments, barberDelayEvents, barberDelays, barbers, jobs, timeBlocks, workingHours } from '../db/schema.js';
import { enqueue } from '../jobs/queue.js';
import type { JobHandler, WorkerLog } from '../jobs/worker.js';
import { heure } from '../messages/fr.js';
import { DEFAULT_POLICY, type Policy } from '../reminders/rules.js';
import { barberSendingNumber } from '../whatsapp/contacts.js';
import type { Sender } from '../whatsapp/sender.js';
import { TEMPLATES } from '../whatsapp/templates.js';

export const CHECKIN_JOB = 'verif_retard';
const TICK_MS = 10 * 60_000;
const MIN = 60_000;

/** On ne demande rien s'il n'a aucun RDV qui commence dans ce délai. */
export const NEXT_APPOINTMENT_WITHIN_MINUTES = 60;

/** Planifie le prochain passage (aux 10 min pile). Sans effet s'il est déjà planifié. */
export async function planCheckinTick(db: Db, now: Date): Promise<void> {
  const slot = Math.floor(now.getTime() / TICK_MS) + 1;
  await enqueue(db, { type: CHECKIN_JOB, runAt: new Date(slot * TICK_MS), dedupeKey: `${CHECKIN_JOB}:${slot}`, maxAttempts: 1 });
}

export type CheckinDecision =
  | { send: true; nextAt: Date }
  | { send: false; reason: 'coupee' | 'pas_de_numero' | 'mauvais_jour' | 'hors_horaires' | 'aucun_rdv_dans_l_heure' | 'bouton_recent' | 'deja_envoyee' };

type BarberRow = Pick<
  typeof barbers.$inferSelect,
  'id' | 'personalPhone' | 'active' | 'delayCheckEnabled' | 'delayCheckDays' | 'delayCheckSentAt'
>;

/** Faut-il demander « T'es à l'heure ? » à ce barber maintenant ? */
export async function checkinDecision(db: Db, barber: BarberRow, now: Date, policy: Policy): Promise<CheckinDecision> {
  if (!barber.personalPhone) return { send: false, reason: 'pas_de_numero' };
  if (!barber.active || !barber.delayCheckEnabled) return { send: false, reason: 'coupee' };
  const day = parisDate(now);
  const weekday = isoWeekday(day);
  if (!barber.delayCheckDays.includes(weekday)) return { send: false, reason: 'mauvais_jour' };

  const intervalStart = new Date(now.getTime() - policy.delayCheckinIntervalMinutes * MIN);
  if (barber.delayCheckSentAt && barber.delayCheckSentAt > intervalStart) return { send: false, reason: 'deja_envoyee' };

  const p = parisParts(now);
  const minutes = p.hour * 60 + p.minute;
  const hours = await db
    .select({ start: workingHours.startTime, end: workingHours.endTime })
    .from(workingHours)
    .where(and(eq(workingHours.barberId, barber.id), eq(workingHours.weekday, weekday)));
  if (!hours.some((h) => minutes >= timeToMinutes(h.start) && minutes < timeToMinutes(h.end))) return { send: false, reason: 'hors_horaires' };
  const [block] = await db
    .select({ id: timeBlocks.id })
    .from(timeBlocks)
    .where(and(eq(timeBlocks.barberId, barber.id), lte(timeBlocks.startsAt, now), gt(timeBlocks.endsAt, now)))
    .limit(1);
  if (block) return { send: false, reason: 'hors_horaires' };

  const [next] = await db
    .select({ startsAt: appointments.startsAt })
    .from(appointments)
    .where(
      and(
        eq(appointments.barberId, barber.id),
        inArray(appointments.status, [...UPCOMING_STATUSES]),
        gt(appointments.startsAt, now),
        lte(appointments.startsAt, new Date(now.getTime() + NEXT_APPOINTMENT_WITHIN_MINUTES * MIN)),
      ),
    )
    .orderBy(asc(appointments.startsAt))
    .limit(1);
  if (!next) return { send: false, reason: 'aucun_rdv_dans_l_heure' };

  const [press] = await db
    .select({ at: max(barberDelayEvents.createdAt) })
    .from(barberDelayEvents)
    .innerJoin(barberDelays, eq(barberDelays.id, barberDelayEvents.barberDelayId))
    .where(and(eq(barberDelays.barberId, barber.id), eq(barberDelays.day, day)));
  if (press?.at && press.at > intervalStart) return { send: false, reason: 'bouton_recent' };

  return { send: true, nextAt: next.startsAt };
}

export interface CheckinDeps {
  db: Db;
  sender: Sender;
  clock: Clock;
  policy: Policy;
  log: WorkerLog;
}

const PREFIX = 'vr:';
const ANSWERS = { ok: 'a_l_heure', '10': 'plus_10', '20': 'plus_20' } as const satisfies Record<string, DelayKind>;

/** Identifiants des 3 boutons, dans l'ordre du modèle : Oui, +10, +20. */
export function checkinButtonIds(barberId: string, sentAt: Date): [string, string, string] {
  const id = (answer: keyof typeof ANSWERS) => `${PREFIX}${barberId}:${sentAt.getTime()}:${answer}`;
  return [id('ok'), id('10'), id('20')];
}

/** Envoie la question aux barbers pour qui c'est le moment. Renvoie le nombre de messages partis. */
export async function runCheckins(deps: CheckinDeps): Promise<number> {
  const { db, log } = deps;
  const now = deps.clock();
  const candidates = await db
    .select()
    .from(barbers)
    .where(and(eq(barbers.active, true), eq(barbers.delayCheckEnabled, true), isNotNull(barbers.personalPhone)));
  let sent = 0;
  for (const b of candidates) {
    const decision = await checkinDecision(db, b, now, deps.policy);
    if (!decision.send) continue;
    const from = await barberSendingNumber(db, b);
    if (!from) {
      log.warn({ barberId: b.id }, "« T'es à l'heure ? » : aucun numéro Peuks actif pour ce barber");
      continue;
    }
    // On réserve le créneau de 2 h AVANT d'envoyer : deux passages simultanés n'envoient qu'une fois.
    const intervalStart = new Date(now.getTime() - deps.policy.delayCheckinIntervalMinutes * MIN);
    const claimed = await db
      .update(barbers)
      .set({ delayCheckSentAt: now })
      .where(and(eq(barbers.id, b.id), or(isNull(barbers.delayCheckSentAt), lte(barbers.delayCheckSentAt, intervalStart))))
      .returning({ id: barbers.id });
    if (claimed.length === 0) continue;

    const result = await deps.sender.smartSend({
      from,
      to: { kind: 'barber', barberId: b.id, waId: b.personalPhone! },
      purpose: 'barber',
      sendKey: `verif_retard:${b.id}:${now.getTime()}`,
      template: {
        def: TEMPLATES.verifRetard,
        params: { heure: heure(decision.nextAt) },
        buttonIds: [...checkinButtonIds(b.id, now)],
      },
    });
    if (result.outcome === 'envoye') sent += 1;
    else log.error({ barberId: b.id, outcome: result.outcome }, "« T'es à l'heure ? » non envoyé");
  }
  return sent;
}

export function checkinHandler(deps: CheckinDeps): JobHandler {
  return {
    async run() {
      const now = deps.clock();
      // Le passage suivant d'abord : une erreur plus bas ne casse pas la chaîne.
      await planCheckinTick(deps.db, now);
      await deps.db
        .delete(jobs)
        .where(and(eq(jobs.type, CHECKIN_JOB), like(jobs.dedupeKey, `${CHECKIN_JOB}:%`), inArray(jobs.status, ['fait', 'echec']), lt(jobs.runAt, new Date(now.getTime() - 24 * 60 * MIN))));
      await runCheckins(deps);
      return 'fait';
    },
  };
}

/**
 * Clic du barber sur un bouton de « T'es à l'heure ? ». `barberId` = le barber dont c'est le numéro
 * perso (déjà vérifié). Renvoie false si le bouton n'est pas (ou plus) valable.
 */
export async function handleCheckinButton(
  db: Db,
  opts: { barberId: string; id: string; now: Date; policy?: Policy },
): Promise<boolean> {
  const m = /^vr:([0-9a-f-]{36}):(\d{10,}):(ok|10|20)$/i.exec(opts.id);
  if (!m || m[1] !== opts.barberId) return false;
  const sentAt = new Date(Number(m[2]));
  if (parisDate(sentAt) !== parisDate(opts.now) || sentAt < parisDateTime(parisDate(opts.now), 0)) return false;
  const kind = ANSWERS[m[3] as keyof typeof ANSWERS];
  return db.transaction(async (tx) => {
    const claimed = await tx
      .update(barbers)
      .set({ delayCheckAnsweredAt: opts.now })
      .where(
        and(
          eq(barbers.id, opts.barberId),
          eq(barbers.delayCheckSentAt, sentAt),
          or(isNull(barbers.delayCheckAnsweredAt), sql`${barbers.delayCheckAnsweredAt} < ${barbers.delayCheckSentAt}`),
        ),
      )
      .returning({ id: barbers.id });
    if (claimed.length === 0) return false;
    await pressDelay(tx, {
      barberId: opts.barberId,
      kind,
      now: opts.now,
      fromCheckin: true,
      groupingSeconds: (opts.policy ?? DEFAULT_POLICY).delayGroupingSeconds,
    });
    return true;
  });
}
