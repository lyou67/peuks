/**
 * Durées : celle d'un client chez un barber (réglée par −5 / +5), la mesure « Fini » et les
 * durées proposées au barber. Rien ici ne dépend de l'affichage : le futur formulaire WhatsApp
 * s'en servira tel quel.
 *
 * Sans aucune mesure ni réglage, la durée d'un RDV est celle de la prestation (plus les
 * suppléments). Rien ne change jamais tout seul : une durée proposée attend un clic.
 */
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, ne, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { appointments, clientDurations, clients, services } from '../db/schema.js';
import { addDays, parisDate, parisDateTime } from './time.js';
import { loadDayDelay } from './delays.js';

const MIN = 60_000;

export const DURATION_MIN = 5;
export const DURATION_MAX = 480;
/** Pas des boutons −5 / +5. */
export const DURATION_STEP = 5;
/** Mesures nécessaires avant de proposer une durée. */
export const MEASURES_NEEDED = 3;
/** On ne regarde que les dernières mesures : un barber devient plus rapide avec le temps. */
export const MEASURES_KEPT = 10;
/** Écart minimal pour proposer une durée propre à un client. */
export const CLIENT_GAP_MINUTES = 10;

// ---------------------------------------------------------------------------
// Calculs
// ---------------------------------------------------------------------------

export const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
};

export const roundDuration = (minutes: number): number =>
  Math.min(DURATION_MAX, Math.max(DURATION_MIN, Math.round(minutes / DURATION_STEP) * DURATION_STEP));

export interface MeasureContext {
  /** Heure prévue et fin prévue du RDV (suppléments et durée du client compris). */
  startsAt: Date;
  endsAt: Date;
  finishedAt: Date;
  /** « Fini » le plus récent de ce barber avant celui-ci, le même jour. */
  previousFinishedAt: Date | null;
  clientReportedLate: boolean;
  /** Le barber avait du retard et n'a pas appuyé sur « Fini » au RDV précédent. */
  startUnknown: boolean;
  movedSameDay: boolean;
}

/** La durée réelle à retenir, en minutes, ou null si la mesure n'est pas fiable. */
export function measuredDuration(c: MeasureContext): number | null {
  if (c.clientReportedLate || c.startUnknown || c.movedSameDay) return null;
  const start = Math.max(c.startsAt.getTime(), c.previousFinishedAt?.getTime() ?? 0);
  const minutes = Math.round((c.finishedAt.getTime() - start) / MIN);
  const planned = (c.endsAt.getTime() - c.startsAt.getTime()) / MIN;
  if (minutes < planned / 2 || minutes > planned * 2) return null;
  return minutes;
}

/** Durée à proposer pour la prestation, ou null. `measures` : les plus récentes d'abord. */
export function proposeForService(measures: number[], current: number): number | null {
  if (measures.length < MEASURES_NEEDED) return null;
  const proposed = roundDuration(median(measures.slice(0, MEASURES_KEPT)));
  return proposed === current ? null : proposed;
}

/** Durée à proposer pour un client : seulement si elle s'écarte d'au moins 10 min de la sienne. */
export function proposeForClient(measures: number[], current: number): number | null {
  const proposed = proposeForService(measures, current);
  return proposed !== null && Math.abs(proposed - current) >= CLIENT_GAP_MINUTES ? proposed : null;
}

// ---------------------------------------------------------------------------
// Durée d'un client
// ---------------------------------------------------------------------------

/** Les durées propres à ce client : prestation → minutes. */
export async function loadClientMinutes(db: Db, clientId: string, serviceIds: string[]): Promise<Map<string, number>> {
  if (serviceIds.length === 0) return new Map();
  const rows = await db
    .select({ serviceId: clientDurations.serviceId, minutes: clientDurations.minutes })
    .from(clientDurations)
    .where(and(eq(clientDurations.clientId, clientId), inArray(clientDurations.serviceId, serviceIds)));
  return new Map(rows.flatMap((r) => (r.minutes === null ? [] : [[r.serviceId, r.minutes] as const])));
}

/** Enregistre la durée d'un client (null, ou celle de la prestation : il la suit de nouveau). */
async function saveClientMinutes(
  db: Db,
  opts: { clientId: string; serviceId: string; minutes: number | null; serviceMinutes: number; reviewedAt?: Date },
): Promise<void> {
  const minutes = opts.minutes === opts.serviceMinutes ? null : opts.minutes;
  const reviewed = opts.reviewedAt ? { reviewedAt: opts.reviewedAt } : {};
  await db
    .insert(clientDurations)
    .values({ clientId: opts.clientId, serviceId: opts.serviceId, minutes, ...reviewed })
    .onConflictDoUpdate({ target: [clientDurations.clientId, clientDurations.serviceId], set: { minutes, ...reviewed } });
}

/**
 * « −5 » / « +5 » depuis un RDV. Vaut pour les prochaines réservations de ce client avec ce barber
 * pour cette prestation : le RDV affiché ne bouge pas.
 */
export async function adjustClientDuration(
  db: Db,
  opts: { barberId: string; appointmentId: string; delta: number },
): Promise<{ minutes: number } | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ clientId: appointments.clientId, serviceId: services.id, serviceMinutes: services.durationMinutes })
      .from(appointments)
      .innerJoin(services, eq(services.id, appointments.serviceId))
      .where(and(eq(appointments.id, opts.appointmentId), eq(appointments.barberId, opts.barberId)));
    if (!row?.clientId) return null;
    const own = (await loadClientMinutes(tx, row.clientId, [row.serviceId])).get(row.serviceId);
    const minutes = Math.min(DURATION_MAX, Math.max(DURATION_MIN, (own ?? row.serviceMinutes) + opts.delta));
    await saveClientMinutes(tx, { clientId: row.clientId, serviceId: row.serviceId, minutes, serviceMinutes: row.serviceMinutes });
    return { minutes };
  });
}

// ---------------------------------------------------------------------------
// « Fini »
// ---------------------------------------------------------------------------

/** Statuts d'un RDV qui a bien lieu. */
const HELD = ['confirme', 'non_confirme', 'honore'] as const;

/** « Fini » est proposé sur un RDV d'aujourd'hui commencé, tant qu'un clic a encore un sens. */
export function canFinish(a: { startsAt: Date; endsAt: Date; status: string; finishedAt: Date | null }, now: Date, delayMinutes: number): boolean {
  if (a.finishedAt || !(HELD as readonly string[]).includes(a.status)) return false;
  if (a.startsAt > now || parisDate(a.startsAt) !== parisDate(now)) return false;
  const planned = a.endsAt.getTime() - a.startsAt.getTime();
  return now.getTime() <= a.startsAt.getTime() + delayMinutes * MIN + 2 * planned;
}

/**
 * Clic sur « Fini ». L'heure est toujours notée (elle sert de début au RDV suivant) ; la durée
 * n'est retenue que si elle est fiable. Le RDV, le planning et les retards ne changent pas.
 */
export async function finishAppointment(
  db: Db,
  opts: { barberId: string; appointmentId: string; now: Date },
): Promise<{ measured: number | null } | null> {
  const { now } = opts;
  const day = parisDate(now);
  return db.transaction(async (tx) => {
    const [a] = await tx
      .select()
      .from(appointments)
      .where(and(eq(appointments.id, opts.appointmentId), eq(appointments.barberId, opts.barberId)))
      .for('update');
    const delay = await loadDayDelay(tx, opts.barberId, day, now);
    const shift = delay.shifts.find((s) => s.id === a?.id)?.shiftMinutes ?? 0;
    if (!a || !canFinish(a, now, shift)) return null;
    const sameDay = and(
      eq(appointments.barberId, opts.barberId),
      ne(appointments.id, a.id),
      gte(appointments.startsAt, parisDateTime(day, 0)),
      lt(appointments.startsAt, parisDateTime(addDays(day, 1), 0)),
    );
    const [lastFinish] = await tx
      .select({ at: appointments.finishedAt })
      .from(appointments)
      .where(and(sameDay, isNotNull(appointments.finishedAt), lt(appointments.finishedAt, now)))
      .orderBy(desc(appointments.finishedAt))
      .limit(1);
    const late = shift > 0 || a.notifiedShiftMinutes > 0;
    let startUnknown = false;
    if (late) {
      const [previous] = await tx
        .select({ finishedAt: appointments.finishedAt })
        .from(appointments)
        .where(and(sameDay, inArray(appointments.status, [...HELD]), lt(appointments.startsAt, a.startsAt)))
        .orderBy(desc(appointments.startsAt))
        .limit(1);
      startUnknown = !previous?.finishedAt;
    }
    const measured = measuredDuration({
      startsAt: a.startsAt,
      endsAt: a.endsAt,
      finishedAt: now,
      previousFinishedAt: lastFinish?.at ?? null,
      clientReportedLate: a.clientLateReportedAt !== null,
      startUnknown,
      movedSameDay: a.movedAt !== null && parisDate(a.movedAt) === parisDate(a.startsAt),
    });
    await tx.update(appointments).set({ finishedAt: now, measuredMinutes: measured, updatedAt: sql`now()` }).where(eq(appointments.id, a.id));
    return { measured };
  });
}

// ---------------------------------------------------------------------------
// Durées proposées au barber
// ---------------------------------------------------------------------------

export interface DurationProposal {
  serviceId: string;
  serviceName: string;
  /** Null : la durée de la prestation. Sinon : celle de ce client. */
  clientId: string | null;
  clientFirstName: string | null;
  current: number;
  proposed: number;
}

/** Ce que les mesures « Fini » de ce barber suggèrent. Les RDV avec supplément sont laissés de côté. */
export async function listProposals(db: Db, barberId: string): Promise<DurationProposal[]> {
  const measures = await db
    .select({
      serviceId: services.id,
      serviceName: services.name,
      serviceMinutes: services.durationMinutes,
      serviceReviewedAt: services.durationReviewedAt,
      clientId: appointments.clientId,
      clientFirstName: clients.firstName,
      minutes: appointments.measuredMinutes,
      finishedAt: appointments.finishedAt,
    })
    .from(appointments)
    .innerJoin(services, eq(services.id, appointments.serviceId))
    .leftJoin(clients, eq(clients.id, appointments.clientId))
    .where(
      and(
        eq(appointments.barberId, barberId),
        isNotNull(appointments.measuredMinutes),
        eq(appointments.supplementMinutes, 0),
        eq(services.active, true),
      ),
    )
    .orderBy(asc(services.sortOrder), asc(services.name), desc(appointments.finishedAt));
  if (measures.length === 0) return [];
  const own = await db
    .select({ clientId: clientDurations.clientId, serviceId: clientDurations.serviceId, minutes: clientDurations.minutes, reviewedAt: clientDurations.reviewedAt })
    .from(clientDurations)
    .where(inArray(clientDurations.serviceId, [...new Set(measures.map((m) => m.serviceId))]));
  const ownOf = new Map(own.map((o) => [`${o.clientId}:${o.serviceId}`, o]));

  const group = <K>(key: (m: (typeof measures)[number]) => K | null) => {
    const out = new Map<K, typeof measures>();
    for (const m of measures) {
      const k = key(m);
      if (k !== null) out.set(k, [...(out.get(k) ?? []), m]);
    }
    return [...out.values()];
  };
  const after = (list: typeof measures, since: Date | null | undefined) =>
    list.filter((m) => !since || m.finishedAt! > since).map((m) => m.minutes!);

  const out: DurationProposal[] = [];
  for (const list of group((m) => m.serviceId)) {
    const s = list[0]!;
    const proposed = proposeForService(after(list, s.serviceReviewedAt), s.serviceMinutes);
    if (proposed !== null) {
      out.push({ serviceId: s.serviceId, serviceName: s.serviceName, clientId: null, clientFirstName: null, current: s.serviceMinutes, proposed });
    }
  }
  for (const list of group((m) => (m.clientId ? `${m.clientId}:${m.serviceId}` : null))) {
    const s = list[0]!;
    const known = ownOf.get(`${s.clientId}:${s.serviceId}`);
    const current = known?.minutes ?? s.serviceMinutes;
    const proposed = proposeForClient(after(list, known?.reviewedAt), current);
    if (proposed !== null) {
      out.push({ serviceId: s.serviceId, serviceName: s.serviceName, clientId: s.clientId, clientFirstName: s.clientFirstName, current, proposed });
    }
  }
  return out;
}

/**
 * Réponse à une durée proposée. La proposition est recalculée : on n'applique jamais un nombre venu
 * de la page. « Ignorer » comme « Accepter » : seules les mesures suivantes en proposeront une autre.
 */
export async function answerProposal(
  db: Db,
  opts: { barberId: string; serviceId: string; clientId: string | null; accept: boolean; now: Date },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const proposal = (await listProposals(tx, opts.barberId)).find((p) => p.serviceId === opts.serviceId && p.clientId === opts.clientId);
    if (!proposal) return false;
    if (!proposal.clientId) {
      await tx
        .update(services)
        .set({ ...(opts.accept ? { durationMinutes: proposal.proposed } : {}), durationReviewedAt: opts.now })
        .where(eq(services.id, proposal.serviceId));
      // Un client réglé sur la nouvelle durée la suit désormais.
      if (opts.accept) {
        await tx
          .update(clientDurations)
          .set({ minutes: null })
          .where(and(eq(clientDurations.serviceId, proposal.serviceId), eq(clientDurations.minutes, proposal.proposed)));
      }
      return true;
    }
    const [service] = await tx.select({ minutes: services.durationMinutes }).from(services).where(eq(services.id, proposal.serviceId));
    const own = (await loadClientMinutes(tx, proposal.clientId, [proposal.serviceId])).get(proposal.serviceId) ?? null;
    await saveClientMinutes(tx, {
      clientId: proposal.clientId,
      serviceId: proposal.serviceId,
      minutes: opts.accept ? proposal.proposed : own,
      serviceMinutes: service!.minutes,
      reviewedAt: opts.now,
    });
    return true;
  });
}
