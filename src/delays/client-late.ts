/**
 * Retard d'un client (CLAUDE.md §4.6).
 *
 *   « Je suis en retard » (menu, ou le mot « retard » dans un message) → [5 min] [10 min] [15 min +]
 *   → « C'est noté, ton barber te confirme » → le barber reçoit 3 choix (WhatsApp perso + écran) :
 *   [Je le prends] [Après le suivant] [Il reprend RDV] → le client reçoit la décision.
 *
 * Sans réponse du barber dans les 5 min : la place est GARDÉE, le client en est informé, et les
 * boutons du barber ne font plus rien. Rien d'automatique contre le client.
 */
import { and, asc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import { UPCOMING_STATUSES } from '../agenda/appointments.js';
import { clientName } from '../agenda/display.js';
import { loadDayDelay, recordNotifiedShift, servingOrder, loadDayAppts, touchCascade } from '../agenda/delays.js';
import { addDays, parisDate, parisDateTime } from '../agenda/time.js';
import type { Clock } from '../clock.js';
import type { Db } from '../db/client.js';
import { appointments, barbers, clients, whatsappNumbers } from '../db/schema.js';
import { enqueue } from '../jobs/queue.js';
import type { JobHandler, WorkerLog } from '../jobs/worker.js';
import { fr, heure } from '../messages/fr.js';
import { DEFAULT_POLICY, type Policy } from '../reminders/rules.js';
import { enqueueFreedSlot } from '../waitlist/offers.js';
import { barberSendingNumber } from '../whatsapp/contacts.js';
import type { FreeContent } from '../whatsapp/payloads.js';
import type { Sender } from '../whatsapp/sender.js';
import { TEMPLATES } from '../whatsapp/templates.js';
import { MENU_BUTTONS } from '../messages/fr.js';

export const BARBER_NOTICE_JOB = 'retard_client_barber';
export const TIMEOUT_JOB = 'retard_client_delai';
export const DECISION_JOB = 'retard_client_decision';

const MIN = 60_000;
/** Le client peut encore annoncer son retard jusqu'à N minutes après l'heure de son RDV. */
export const LATE_REPORT_GRACE_MINUTES = 30;

export const LATE_MINUTES_CHOICES = [5, 10, 15] as const;
export type LateDecision = 'je_le_prends' | 'apres_le_suivant' | 'reprend_rdv';

const REPORT_PREFIX = 'rc:';
const DECIDE_PREFIX = 'bc:';
const DECISION_CODES = { p: 'je_le_prends', a: 'apres_le_suivant', r: 'reprend_rdv' } as const satisfies Record<string, LateDecision>;

export const CLIENT_LATE_IDS = { report: REPORT_PREFIX, decide: DECIDE_PREFIX } as const;

export const reportButtonId = (appointmentId: string, startsAt: Date, minutes: number) =>
  `${REPORT_PREFIX}${appointmentId}:${startsAt.getTime()}:${minutes}`;

/** Identifiants des 3 boutons du barber, dans l'ordre du modèle. */
export function decisionButtonIds(appointmentId: string, startsAt: Date): [string, string, string] {
  const id = (code: keyof typeof DECISION_CODES) => `${DECIDE_PREFIX}${appointmentId}:${startsAt.getTime()}:${code}`;
  return [id('p'), id('a'), id('r')];
}

/** Le message parle-t-il d'un retard ? Volontairement simple (l'IA viendra à l'étape 7). */
export function mentionsLateness(text: string): boolean {
  return /\bretard\b/i.test(text);
}

export const minutesLabel = (minutes: number): string => (minutes >= 15 ? '15+' : String(minutes));

export interface LateCandidate {
  id: string;
  startsAt: Date;
  reported: boolean;
}

/** Le RDV d'aujourd'hui pour lequel ce client peut annoncer un retard (null s'il n'en a pas). */
export async function findLateCandidate(
  db: Db,
  opts: { clientId: string; barberId?: string; now: Date },
): Promise<LateCandidate | null> {
  const day = parisDate(opts.now);
  const rows = await db
    .select({ id: appointments.id, startsAt: appointments.startsAt, reportedAt: appointments.clientLateReportedAt })
    .from(appointments)
    .where(
      and(
        eq(appointments.clientId, opts.clientId),
        opts.barberId ? eq(appointments.barberId, opts.barberId) : undefined,
        inArray(appointments.status, [...UPCOMING_STATUSES]),
        gt(appointments.startsAt, new Date(opts.now.getTime() - LATE_REPORT_GRACE_MINUTES * MIN)),
        lt(appointments.startsAt, parisDateTime(addDays(day, 1), 0)),
      ),
    )
    .orderBy(asc(appointments.startsAt));
  const a = rows.find((r) => r.reportedAt === null) ?? rows[0];
  return a ? { id: a.id, startsAt: a.startsAt, reported: a.reportedAt !== null } : null;
}

/** Clic du client sur [5 min] [10 min] [15 min +]. Une seule annonce par RDV. */
export async function reportClientLate(
  db: Db,
  opts: { arg: string; clientId: string; now: Date; policy?: Policy },
): Promise<'note' | 'deja' | 'invalide'> {
  const m = /^([0-9a-f-]{36}):(\d{10,}):(5|10|15)$/i.exec(opts.arg);
  if (!m) return 'invalide';
  const [, id, ms, minutes] = m as unknown as [string, string, string, string];
  const startsAt = new Date(Number(ms));
  if (parisDate(startsAt) !== parisDate(opts.now) || startsAt.getTime() <= opts.now.getTime() - LATE_REPORT_GRACE_MINUTES * MIN) {
    return 'invalide';
  }
  return db.transaction(async (tx) => {
    const same = and(
      eq(appointments.id, id),
      eq(appointments.clientId, opts.clientId),
      eq(appointments.startsAt, startsAt),
      inArray(appointments.status, [...UPCOMING_STATUSES]),
    );
    const [claimed] = await tx
      .update(appointments)
      .set({ clientLateMinutes: Number(minutes), clientLateReportedAt: opts.now, updatedAt: sql`now()` })
      .where(and(same, isNull(appointments.clientLateReportedAt)))
      .returning({ id: appointments.id });
    if (!claimed) {
      const [exists] = await tx.select({ id: appointments.id }).from(appointments).where(same);
      return exists ? ('deja' as const) : ('invalide' as const);
    }
    const appointment = { id, startsAt };
    await enqueue(tx, { type: BARBER_NOTICE_JOB, runAt: opts.now, dedupeKey: `${BARBER_NOTICE_JOB}:${id}:${ms}`, appointment });
    const timeout = (opts.policy ?? DEFAULT_POLICY).clientLateTimeoutMinutes;
    await enqueue(tx, { type: TIMEOUT_JOB, runAt: new Date(opts.now.getTime() + timeout * MIN), dedupeKey: `${TIMEOUT_JOB}:${id}:${ms}`, appointment });
    return 'note' as const;
  });
}

/**
 * Décision du barber (bouton WhatsApp ou écran). `barberId` = le barber qui agit : le RDV doit
 * être chez lui. Renvoie false si ce n'est plus possible (déjà décidé, plus de 5 min, RDV annulé…).
 */
export async function decideClientLate(
  db: Db,
  opts: { barberId: string; appointmentId: string; startsAtMs: number; decision: LateDecision; now: Date; policy?: Policy },
): Promise<boolean> {
  const policy = opts.policy ?? DEFAULT_POLICY;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`retard:${opts.barberId}`}))`);
    const startsAt = new Date(opts.startsAtMs);
    const cancel = opts.decision === 'reprend_rdv';
    const [a] = await tx
      .update(appointments)
      .set({
        clientLateDecision: opts.decision,
        clientLateDecidedAt: opts.now,
        // « Il reprend RDV » = annulation par le barber : jamais une annulation tardive du client.
        ...(cancel ? { status: 'annule' as const, cancelledAt: opts.now, cancelledBy: 'barber' as const } : {}),
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(appointments.id, opts.appointmentId),
          eq(appointments.barberId, opts.barberId),
          eq(appointments.startsAt, startsAt),
          inArray(appointments.status, [...UPCOMING_STATUSES]),
          isNull(appointments.clientLateDecision),
          gt(appointments.clientLateReportedAt, new Date(opts.now.getTime() - policy.clientLateTimeoutMinutes * MIN)),
        ),
      )
      .returning({ id: appointments.id, clientId: appointments.clientId });
    if (!a) return false;

    const day = parisDate(startsAt);
    if (opts.decision === 'apres_le_suivant') {
      const order = servingOrder(await loadDayAppts(tx, opts.barberId, day));
      const next = order[order.findIndex((x) => x.id === a.id) + 1];
      if (next) await tx.update(appointments).set({ passAfterAppointmentId: next.id }).where(eq(appointments.id, a.id));
    }
    if (cancel) {
      // Compteur à part : une statistique, sans effet sur « habitué fiable ».
      if (a.clientId) await tx.update(clients).set({ lateRebookCount: sql`${clients.lateRebookCount} + 1` }).where(eq(clients.id, a.clientId));
      await enqueueFreedSlot(tx, { barberId: opts.barberId, startsAt, eventId: `${a.id}:c`, excludeClientId: a.clientId }, opts.now);
    } else {
      // Sa nouvelle heure part dans le message de décision : pas d'alerte de retard en plus.
      const delay = await loadDayDelay(tx, opts.barberId, day, opts.now);
      const mine = delay.shifts.find((s) => s.id === a.id);
      if (mine && mine.shiftMinutes > 0) await recordNotifiedShift(tx, a.id, mine.shiftMinutes);
    }
    await touchCascade(tx, { barberId: opts.barberId, day, now: opts.now, groupingSeconds: policy.delayGroupingSeconds });
    await enqueue(tx, {
      type: DECISION_JOB,
      runAt: opts.now,
      payload: { appointmentId: a.id, startsAtMs: opts.startsAtMs },
      dedupeKey: `${DECISION_JOB}:${a.id}:${opts.startsAtMs}`,
    });
    return true;
  });
}

/** Clic du barber sur un bouton « bc:… ». */
export async function handleDecisionButton(
  db: Db,
  opts: { barberId: string; id: string; now: Date; policy?: Policy },
): Promise<boolean> {
  const m = /^bc:([0-9a-f-]{36}):(\d{10,}):([par])$/i.exec(opts.id);
  if (!m) return false;
  return decideClientLate(db, {
    barberId: opts.barberId,
    appointmentId: m[1]!,
    startsAtMs: Number(m[2]),
    decision: DECISION_CODES[m[3] as keyof typeof DECISION_CODES],
    now: opts.now,
    ...(opts.policy ? { policy: opts.policy } : {}),
  });
}

export interface PendingLate {
  appointmentId: string;
  startsAt: Date;
  clientFirstName: string | null;
  minutes: number;
}

/** Retards de clients en attente d'une décision de ce barber (carte de l'écran). */
export async function listPendingLates(db: Db, opts: { barberId: string; now: Date; policy?: Policy }): Promise<PendingLate[]> {
  const rows = await db
    .select({
      appointmentId: appointments.id,
      startsAt: appointments.startsAt,
      clientFirstName: clientName,
      minutes: appointments.clientLateMinutes,
    })
    .from(appointments)
    .innerJoin(clients, eq(clients.id, appointments.clientId))
    .where(
      and(
        eq(appointments.barberId, opts.barberId),
        inArray(appointments.status, [...UPCOMING_STATUSES]),
        isNull(appointments.clientLateDecision),
        gt(appointments.clientLateReportedAt, new Date(opts.now.getTime() - (opts.policy ?? DEFAULT_POLICY).clientLateTimeoutMinutes * MIN)),
      ),
    )
    .orderBy(asc(appointments.startsAt));
  return rows.map((r) => ({ ...r, minutes: r.minutes ?? 0 }));
}

// ---------------------------------------------------------------------------
// Tâches
// ---------------------------------------------------------------------------

export interface ClientLateDeps {
  db: Db;
  sender: Sender;
  clock: Clock;
  log: WorkerLog;
}

async function loadContext(db: Db, appointmentId: string) {
  const [row] = await db
    .select({
      id: appointments.id,
      status: appointments.status,
      startsAt: appointments.startsAt,
      minutes: appointments.clientLateMinutes,
      decision: appointments.clientLateDecision,
      barberId: barbers.id,
      salonId: barbers.salonId,
      barberName: barbers.firstName,
      personalPhone: barbers.personalPhone,
      clientId: clients.id,
      waId: clients.waId,
      clientName,
      numberId: whatsappNumbers.id,
      phoneNumberId: whatsappNumbers.phoneNumberId,
    })
    .from(appointments)
    .innerJoin(barbers, eq(barbers.id, appointments.barberId))
    .innerJoin(clients, eq(clients.id, appointments.clientId))
    .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, clients.whatsappNumberId))
    .where(eq(appointments.id, appointmentId));
  return row ?? null;
}

export function clientLateHandlers(deps: ClientLateDeps): Record<string, JobHandler> {
  const { db, sender, log } = deps;

  /** Message libre au client : il vient d'écrire, sa fenêtre est ouverte. Jamais de modèle payant. */
  async function toClient(c: NonNullable<Awaited<ReturnType<typeof loadContext>>>, sendKey: string, key: string, content: FreeContent) {
    const result = await sender.smartSend({
      from: { id: c.numberId, phoneNumberId: c.phoneNumberId },
      to: { kind: 'client', clientId: c.clientId, waId: c.waId },
      purpose: 'alerte_retard',
      sendKey,
      appointmentId: c.id,
      free: { key, content },
    });
    if (result.outcome === 'echec') throw new Error(`Message « ${key} » refusé par Meta : ${result.error}`);
    if (result.outcome === 'non_envoye') log.info({ appointmentId: c.id, reason: result.reason }, `Message « ${key} » non envoyé`);
  }

  return {
    [BARBER_NOTICE_JOB]: {
      async run(job) {
        const c = job.appointmentId ? await loadContext(db, job.appointmentId) : null;
        if (!c || c.decision || !c.minutes) return 'ignore';
        if (!c.personalPhone) {
          log.info({ appointmentId: c.id }, "Retard d'un client : pas de numéro perso, le barber le voit sur son écran");
          return 'fait';
        }
        const from = await barberSendingNumber(db, { id: c.barberId, salonId: c.salonId });
        if (!from) return 'ignore';
        const result = await sender.smartSend({
          from,
          to: { kind: 'barber', barberId: c.barberId, waId: c.personalPhone },
          purpose: 'barber',
          sendKey: `retard_client:${c.id}:${c.startsAt.getTime()}`,
          appointmentId: c.id,
          template: {
            def: TEMPLATES.retardClient,
            params: { client: c.clientName ?? 'Un client', minutes: minutesLabel(c.minutes), heure: heure(c.startsAt) },
            buttonIds: [...decisionButtonIds(c.id, c.startsAt)],
          },
        });
        if (result.outcome === 'echec') throw new Error(`Notification de retard client refusée par Meta : ${result.error}`);
        return 'fait';
      },
    },

    [TIMEOUT_JOB]: {
      async run(job) {
        const c = job.appointmentId ? await loadContext(db, job.appointmentId) : null;
        if (!c || c.decision || !c.minutes) return 'ignore';
        await toClient(c, `retard_client_delai:${c.id}:${c.startsAt.getTime()}`, 'retard_place_gardee', {
          type: 'text',
          body: fr.retardClient.placeGardee(c.barberName),
        });
        return 'fait';
      },
    },

    [DECISION_JOB]: {
      async run(job) {
        const p = job.payload as { appointmentId?: string; startsAtMs?: number };
        const c = p.appointmentId ? await loadContext(db, p.appointmentId) : null;
        if (!c || !c.decision || c.startsAt.getTime() !== p.startsAtMs) return 'ignore';
        const key = `retard_client_decision:${c.id}:${p.startsAtMs}`;
        if (c.decision === 'reprend_rdv') {
          await toClient(c, key, 'retard_reprend_rdv', {
            type: 'buttons',
            body: fr.retardClient.reprend(c.barberName, c.startsAt),
            buttons: [{ id: MENU_BUTTONS[0].id, title: fr.boutonReprendreRdv }],
          });
          return 'fait';
        }
        if (c.status === 'annule') return 'ignore';
        const delay = await loadDayDelay(db, c.barberId, parisDate(c.startsAt), deps.clock());
        const passage = delay.shifts.find((s) => s.id === c.id)?.newStartsAt ?? c.startsAt;
        await toClient(c, key, c.decision === 'apres_le_suivant' ? 'retard_apres_suivant' : 'retard_je_le_prends', {
          type: 'text',
          body: c.decision === 'apres_le_suivant' ? fr.retardClient.apresLeSuivant(c.barberName, passage) : fr.retardClient.jeLePrends(c.barberName, passage),
        });
        return 'fait';
      },
    },
  };
}
