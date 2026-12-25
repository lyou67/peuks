/**
 * Imprévu du barber (CLAUDE.md §4.7).
 *
 * Le barber choisit une plage (ou la journée), voit les clients concernés, confirme. Alors, en une
 * transaction : la plage est bloquée, les RDV à venir dessus sont annulés (par le barber, jamais
 * une annulation tardive du client) et une tâche « prévenir ce client » est planifiée par RDV.
 *
 * - Fenêtre de 24 h ouverte : message libre avec [Prendre avec <collègue>] (si le report est activé
 *   et qu'un collègue a de la place ce jour-là), [Autre jour], [J'annule].
 * - Fenêtre fermée : modèle `peuks_imprevu`, un bouton « Reprendre RDV » ; au clic, les mêmes choix.
 * - Aucun plafond de modèles ne bloque un imprévu.
 * - Message pas parti : le client réapparaît sur l'écran avec « Ouvrir WhatsApp ».
 */
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import { UPCOMING_STATUSES } from '../agenda/appointments.js';
import { findDaySlots } from '../agenda/availability.js';
import { loadClientMinutes } from '../agenda/durations.js';
import { clientName } from '../agenda/display.js';
import { parisDate } from '../agenda/time.js';
import type { Clock } from '../clock.js';
import type { Db } from '../db/client.js';
import { appointments, barbers, clients, jobs, outboundMessages, salons, services, timeBlocks, whatsappNumbers } from '../db/schema.js';
import { enqueue } from '../jobs/queue.js';
import type { JobHandler, WorkerLog } from '../jobs/worker.js';
import { fr, heure, jourCourt } from '../messages/fr.js';
import { LIMITS } from '../whatsapp/limits.js';
import type { FreeContent } from '../whatsapp/payloads.js';
import { receivesReferral, sendsReferral } from '../referral/rules.js';
import type { Sender } from '../whatsapp/sender.js';
import { TEMPLATES } from '../whatsapp/templates.js';

export const IMPREVU_JOB = 'imprevu_envoi';

const jobKey = (appointmentId: string, startsAt: Date) => `imprevu:${appointmentId}:${startsAt.getTime()}`;

// ---------------------------------------------------------------------------
// Déclarer
// ---------------------------------------------------------------------------

export interface AffectedAppointment {
  id: string;
  startsAt: Date;
  clientFirstName: string | null;
  serviceName: string | null;
  /** RDV saisi à la main et pas relié à WhatsApp : le barber le prévient lui-même. */
  noWhatsApp: boolean;
}

const affectedBy = (opts: { barberId: string; start: Date; end: Date; now: Date }) =>
  and(
    eq(appointments.barberId, opts.barberId),
    inArray(appointments.status, [...UPCOMING_STATUSES]),
    gt(appointments.startsAt, opts.now),
    lt(appointments.startsAt, opts.end),
    gt(appointments.endsAt, opts.start),
  );

/** Les RDV à venir qu'un imprévu sur cette plage annulerait (écran de confirmation). */
export async function listAffected(
  db: Db,
  opts: { barberId: string; start: Date; end: Date; now: Date },
): Promise<AffectedAppointment[]> {
  return db
    .select({
      id: appointments.id,
      startsAt: appointments.startsAt,
      clientFirstName: clientName,
      serviceName: services.name,
      noWhatsApp: sql<boolean>`${appointments.clientId} is null`,
    })
    .from(appointments)
    .leftJoin(clients, eq(clients.id, appointments.clientId))
    .leftJoin(services, eq(services.id, appointments.serviceId))
    .where(affectedBy(opts))
    .orderBy(asc(appointments.startsAt));
}

/** Bloque la plage, annule les RDV à venir dessus et planifie le message à chaque client. */
export async function applyImprevu(
  db: Db,
  opts: { barberId: string; start: Date; end: Date; now: Date; reason?: string | null },
): Promise<{ ok: true; cancelled: number } | { ok: false; reason: 'plage_invalide' }> {
  if (!(opts.start < opts.end)) return { ok: false, reason: 'plage_invalide' };
  return db.transaction(async (tx) => {
    await tx.insert(timeBlocks).values({
      barberId: opts.barberId,
      kind: 'imprevu',
      startsAt: opts.start,
      endsAt: opts.end,
      reason: opts.reason?.trim().slice(0, 100) || null,
    });
    const rows = await tx
      .update(appointments)
      .set({ status: 'annule', cancelledAt: opts.now, cancelledBy: 'barber', imprevuAt: opts.now, barberChangeAt: null, barberChangeFrom: null, updatedAt: sql`now()` })
      .where(affectedBy(opts))
      .returning({ id: appointments.id, startsAt: appointments.startsAt });
    for (const a of rows) {
      // Pas liée au RDV (`appointment`) : il est annulé, la tâche serait ignorée.
      await enqueue(tx, {
        type: IMPREVU_JOB,
        runAt: opts.now,
        payload: { appointmentId: a.id, startsAtMs: a.startsAt.getTime() },
        dedupeKey: jobKey(a.id, a.startsAt),
      });
    }
    return { ok: true as const, cancelled: rows.length };
  });
}

/** Parmi ces RDV, ceux dont le message va partir d'une seconde à l'autre (aucune tentative ratée). */
export async function imprevuSending(db: Db, appts: { id: string; startsAt: Date }[]): Promise<Set<string>> {
  if (appts.length === 0) return new Set();
  const keys = new Map(appts.map((a) => [jobKey(a.id, a.startsAt), a.id]));
  const rows = await db
    .select({ key: jobs.dedupeKey, status: jobs.status, attempts: jobs.attempts })
    .from(jobs)
    .where(inArray(jobs.dedupeKey, [...keys.keys()]));
  const out = new Set<string>();
  for (const r of rows) {
    const sending = (r.status === 'a_faire' && r.attempts === 0) || (r.status === 'en_cours' && r.attempts <= 1);
    if (sending && r.key) out.add(keys.get(r.key)!);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Le collègue
// ---------------------------------------------------------------------------

export interface ColleagueSlot {
  barberId: string;
  barberName: string;
  serviceId: string;
  serviceName: string;
  durationMinutes: number;
  priceCents: number;
  startsAt: Date;
}

/**
 * Le créneau libre le plus proche de l'heure annulée, le même jour, chez un collègue du salon qui
 * fait la même prestation (même nom). Le report doit être activé des DEUX côtés. null sinon.
 */
export async function findColleagueSlot(db: Db, opts: { appointmentId: string; now: Date }): Promise<ColleagueSlot | null> {
  const [origin] = await db
    .select({
      startsAt: appointments.startsAt,
      clientId: appointments.clientId,
      serviceName: services.name,
      barberId: barbers.id,
      salonId: barbers.salonId,
      status: barbers.status,
      ownSend: barbers.colleagueReferralEnabled,
      ownReceive: barbers.colleagueReceiveEnabled,
      salon: salons.colleagueReferralEnabled,
    })
    .from(appointments)
    .innerJoin(barbers, eq(barbers.id, appointments.barberId))
    .innerJoin(salons, eq(salons.id, barbers.salonId))
    .innerJoin(services, eq(services.id, appointments.serviceId))
    .where(eq(appointments.id, opts.appointmentId));
  if (!origin || !sendsReferral(origin)) return null;

  const colleagues = await db
    .select({
      id: barbers.id,
      firstName: barbers.firstName,
      status: barbers.status,
      ownSend: barbers.colleagueReferralEnabled,
      ownReceive: barbers.colleagueReceiveEnabled,
      slotStepMinutes: barbers.slotStepMinutes,
      minBookingNoticeMinutes: barbers.minBookingNoticeMinutes,
      serviceId: services.id,
      serviceName: services.name,
      durationMinutes: services.durationMinutes,
      priceCents: services.priceCents,
    })
    .from(barbers)
    .innerJoin(services, and(eq(services.barberId, barbers.id), eq(services.active, true)))
    .where(
      and(
        eq(barbers.salonId, origin.salonId),
        eq(barbers.active, true),
        ne(barbers.id, origin.barberId),
        sql`lower(trim(${services.name})) = lower(trim(${origin.serviceName}))`,
      ),
    )
    .orderBy(asc(barbers.firstName));
  const own = origin.clientId ? await loadClientMinutes(db, origin.clientId, colleagues.map((c) => c.serviceId)) : new Map<string, number>();

  let best: ColleagueSlot | null = null;
  const distance = (d: Date) => Math.abs(d.getTime() - origin.startsAt.getTime());
  for (const listed of colleagues) {
    const c = { ...listed, durationMinutes: own.get(listed.serviceId) ?? listed.durationMinutes };
    if (!receivesReferral({ ...c, salon: origin.salon })) continue;
    const slots = await findDaySlots(
      db,
      { barber: { id: c.id, slotStepMinutes: c.slotStepMinutes, minBookingNoticeMinutes: c.minBookingNoticeMinutes }, durationMinutes: c.durationMinutes, now: opts.now },
      parisDate(origin.startsAt),
    );
    for (const s of slots) {
      if (best && distance(s) >= distance(best.startsAt)) continue;
      best = {
        barberId: c.id,
        barberName: c.firstName,
        serviceId: c.serviceId,
        serviceName: c.serviceName,
        durationMinutes: c.durationMinutes,
        priceCents: c.priceCents,
        startsAt: s,
      };
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Messages au client
// ---------------------------------------------------------------------------

export const IMPREVU_IDS = { choice: 'im:', confirm: 'im_oui:' } as const;

const choiceId = (appointmentId: string, code: 'r' | 'c' | 'j' | 'n') => `${IMPREVU_IDS.choice}${appointmentId}:${code}`;

function colleagueButton(name: string): string {
  const max = LIMITS.buttons.buttonTitle;
  for (const title of [fr.imprevu.prendreAvec(name), fr.imprevu.avec(name)]) if (title.length <= max) return title;
  return fr.imprevu.avec(name).slice(0, max - 1) + '…';
}

/** [Prendre avec Yanis] [Autre jour] [J'annule], sous le texte donné. */
export function choicesContent(appointmentId: string, text: string, colleague: ColleagueSlot | null): FreeContent {
  return {
    type: 'buttons',
    body: colleague ? `${text}\n${fr.imprevu.collegue(colleague.barberName, colleague.startsAt)}` : text,
    buttons: [
      ...(colleague ? [{ id: choiceId(appointmentId, 'c'), title: colleagueButton(colleague.barberName) }] : []),
      { id: choiceId(appointmentId, 'j'), title: fr.imprevu.autreJour },
      { id: choiceId(appointmentId, 'n'), title: fr.imprevu.jAnnule },
    ],
  };
}

async function reachedMeta(db: Db, outboundId: string | null): Promise<boolean> {
  if (!outboundId) return false;
  const [row] = await db.select({ status: outboundMessages.status }).from(outboundMessages).where(eq(outboundMessages.id, outboundId));
  return row !== undefined && row.status !== 'failed' && row.status !== 'en_cours';
}

export interface ImprevuDeps {
  db: Db;
  sender: Sender;
  clock: Clock;
  log: WorkerLog;
}

export function imprevuHandler(deps: ImprevuDeps): JobHandler {
  const { db, sender, log } = deps;
  return {
    async run(job) {
      const p = job.payload as { appointmentId?: string; startsAtMs?: number };
      if (!p.appointmentId || !p.startsAtMs) return 'ignore';
      const now = deps.clock();
      const [a] = await db
        .select({
          id: appointments.id,
          startsAt: appointments.startsAt,
          barberName: barbers.firstName,
          clientId: clients.id,
          waId: clients.waId,
          numberId: whatsappNumbers.id,
          phoneNumberId: whatsappNumbers.phoneNumberId,
        })
        .from(appointments)
        .innerJoin(barbers, eq(barbers.id, appointments.barberId))
        .innerJoin(clients, eq(clients.id, appointments.clientId))
        .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, clients.whatsappNumberId))
        .where(and(eq(appointments.id, p.appointmentId), isNotNull(appointments.imprevuAt), isNull(appointments.imprevuNotifiedAt)));
      if (!a || a.startsAt.getTime() !== p.startsAtMs || a.startsAt <= now) return 'ignore';

      const jour = jourCourt(parisDate(a.startsAt));
      const colleague = await findColleagueSlot(db, { appointmentId: a.id, now });
      const result = await sender.smartSend({
        from: { id: a.numberId, phoneNumberId: a.phoneNumberId },
        to: { kind: 'client', clientId: a.clientId, waId: a.waId },
        purpose: 'imprevu',
        sendKey: jobKey(a.id, a.startsAt),
        appointmentId: a.id,
        template: {
          def: TEMPLATES.imprevu,
          params: { barber: a.barberName, jour, heure: heure(a.startsAt) },
          buttonIds: [choiceId(a.id, 'r')],
        },
        free: { key: 'imprevu', content: choicesContent(a.id, fr.imprevu.message(a.barberName, a.startsAt), colleague) },
      });
      if (result.outcome === 'echec') throw new Error(`Message d'imprévu refusé par Meta : ${result.error}`);
      if (result.outcome === 'envoye' || (result.outcome === 'deja_envoye' && (await reachedMeta(db, result.outboundId)))) {
        await db.update(appointments).set({ imprevuNotifiedAt: deps.clock() }).where(eq(appointments.id, a.id));
      } else {
        log.info({ appointmentId: a.id, outcome: result.outcome }, "Message d'imprévu non envoyé : au barber de prévenir");
      }
      return 'fait';
    },
  };
}

/** Le barber a prévenu lui-même un client dont le RDV est déjà annulé pour imprévu (case « Prévenu »). */
export async function markCancelledNotified(db: Db, opts: { barberId: string; appointmentId: string; now: Date }): Promise<boolean> {
  const rows = await db
    .update(appointments)
    .set({ imprevuNotifiedAt: opts.now, updatedAt: sql`now()` })
    .where(and(eq(appointments.id, opts.appointmentId), eq(appointments.barberId, opts.barberId), isNotNull(appointments.imprevuAt), isNull(appointments.imprevuNotifiedAt)))
    .returning({ id: appointments.id });
  return rows.length > 0;
}

/** Le RDV annulé pour imprévu visé par un bouton du client (null s'il n'est pas à lui). */
export async function findImprevuAppointment(db: Db, opts: { appointmentId: string; clientId: string }) {
  if (!/^[0-9a-f-]{36}$/i.test(opts.appointmentId)) return null;
  const [a] = await db
    .select({ id: appointments.id, startsAt: appointments.startsAt, barberId: appointments.barberId, serviceId: appointments.serviceId, barberName: barbers.firstName })
    .from(appointments)
    .innerJoin(barbers, eq(barbers.id, appointments.barberId))
    .where(and(eq(appointments.id, opts.appointmentId), eq(appointments.clientId, opts.clientId), isNotNull(appointments.imprevuAt)));
  return a ?? null;
}
