/**
 * La journée d'un barber vue depuis son écran : planning, blocages, imprévu, venu / lapin,
 * occupation du fauteuil.
 */
import { and, asc, eq, gt, inArray, isNotNull, lt, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from '../db/client.js';
import { isOverlapError } from '../db/errors.js';
import { appointments, barbers, clientDurations, clients, services, timeBlocks, workingHours } from '../db/schema.js';
import { BUSY_STATUSES } from './availability.js';
import { UPCOMING_STATUSES } from './appointments.js';
import { clientName, clientPhone } from './display.js';
import { addDays, isoWeekday, parisDate, parisDateTime, timeToMinutes } from './time.js';

/** Le barber qui a envoyé le client (« reporté depuis … »). */
const referrers = alias(barbers, 'referrers');

const dayBounds = (day: string) => ({ from: parisDateTime(day, 0), to: parisDateTime(addDays(day, 1), 0) });

export interface PlanningAppt {
  id: string;
  startsAt: Date;
  endsAt: Date;
  status: (typeof appointments.$inferSelect)['status'];
  serviceName: string | null;
  /** « Barbe + Contour ». */
  supplementNames: string | null;
  /** Durée de la prestation, et celle propre à ce client s'il en a une. */
  serviceMinutes: number | null;
  clientMinutes: number | null;
  /** RDV relié à une fiche client (la durée propre à ce client est alors réglable). */
  linked: boolean;
  finishedAt: Date | null;
  measuredMinutes: number | null;
  priceCents: number;
  clientFirstName: string | null;
  /** « Reporté depuis <barber> ». */
  referredFromName: string | null;
  clientWaId: string | null;
  /** Saisi à la main par le barber (déplaçable et annulable depuis l'écran). */
  manual: boolean;
  /** Saisi à la main et pas relié à WhatsApp : ni rappel ni message. */
  noWhatsApp: boolean;
  notifiedShiftMinutes: number;
  imprevuNotifiedAt: Date | null;
  /** RDV annulé par un « Imprévu » à cette date. */
  imprevuAt: Date | null;
}

export interface PlanningBlock {
  id: string;
  kind: 'bloque' | 'jour_off' | 'imprevu';
  startsAt: Date;
  endsAt: Date;
  reason: string | null;
}

/**
 * Plusieurs jours qui se suivent, en trois requêtes quel que soit leur nombre (la vue « Semaine »
 * en demandait une vingtaine). Par jour : RDV (actifs, venus, lapins, et annulés pour imprévu),
 * blocages et horaires.
 */
export async function loadPlanningDays(db: Db, barberId: string, days: string[]) {
  const from = dayBounds(days[0]!).from;
  const to = dayBounds(days[days.length - 1]!).to;
  const [appts, blocks, hours] = await Promise.all([
    db
      .select({
        id: appointments.id,
        startsAt: appointments.startsAt,
        endsAt: appointments.endsAt,
        status: appointments.status,
        serviceName: services.name,
        supplementNames: appointments.supplementNames,
        serviceMinutes: services.durationMinutes,
        clientMinutes: clientDurations.minutes,
        linked: sql<boolean>`${appointments.clientId} is not null and ${appointments.serviceId} is not null`,
        finishedAt: appointments.finishedAt,
        measuredMinutes: appointments.measuredMinutes,
        priceCents: appointments.priceCents,
        clientFirstName: clientName,
        clientWaId: clientPhone,
        manual: sql<boolean>`${appointments.source} = 'barber'`,
        noWhatsApp: sql<boolean>`${appointments.source} = 'barber' and ${appointments.clientId} is null`,
        referredFromName: referrers.firstName,
        notifiedShiftMinutes: appointments.notifiedShiftMinutes,
        imprevuNotifiedAt: appointments.imprevuNotifiedAt,
        imprevuAt: appointments.imprevuAt,
      })
      .from(appointments)
      .leftJoin(services, eq(services.id, appointments.serviceId))
      .leftJoin(clients, eq(clients.id, appointments.clientId))
      .leftJoin(referrers, eq(referrers.id, appointments.referredFromBarberId))
      .leftJoin(clientDurations, and(eq(clientDurations.clientId, appointments.clientId), eq(clientDurations.serviceId, appointments.serviceId)))
      .where(
        and(
          eq(appointments.barberId, barberId),
          lt(appointments.startsAt, to),
          gt(appointments.endsAt, from),
          or(
            inArray(appointments.status, [...BUSY_STATUSES, 'lapin']),
            isNotNull(appointments.imprevuNotifiedAt),
            isNotNull(appointments.imprevuAt),
          ),
        ),
      )
      .orderBy(asc(appointments.startsAt)),
    db
      .select({ id: timeBlocks.id, kind: timeBlocks.kind, startsAt: timeBlocks.startsAt, endsAt: timeBlocks.endsAt, reason: timeBlocks.reason })
      .from(timeBlocks)
      .where(and(eq(timeBlocks.barberId, barberId), lt(timeBlocks.startsAt, to), gt(timeBlocks.endsAt, from)))
      .orderBy(asc(timeBlocks.startsAt)),
    db
      .select({ weekday: workingHours.weekday, startTime: workingHours.startTime, endTime: workingHours.endTime })
      .from(workingHours)
      .where(eq(workingHours.barberId, barberId))
      .orderBy(asc(workingHours.startTime)),
  ]);
  return days.map((day) => {
    const bounds = dayBounds(day);
    const inDay = (x: { startsAt: Date; endsAt: Date }) => x.startsAt < bounds.to && x.endsAt > bounds.from;
    return {
      day,
      appts: (appts as PlanningAppt[]).filter(inDay),
      blocks: (blocks as PlanningBlock[]).filter(inDay),
      hours: hours.filter((h) => h.weekday === isoWeekday(day)).map(({ startTime, endTime }) => ({ startTime, endTime })),
    };
  });
}

export async function loadPlanning(db: Db, barberId: string, day: string) {
  const [{ appts, blocks, hours }] = (await loadPlanningDays(db, barberId, [day])) as [Awaited<ReturnType<typeof loadPlanningDays>>[number]];
  return { appts, blocks, hours };
}

/** Clients touchés par un imprévu : RDV qui chevauchent une plage « imprévu » du jour. */
export function imprevuAffected(appts: PlanningAppt[], blocks: PlanningBlock[]): PlanningAppt[] {
  const imprevus = blocks.filter((b) => b.kind === 'imprevu');
  return appts.filter(
    (a) =>
      (UPCOMING_STATUSES as readonly string[]).includes(a.status) || a.imprevuNotifiedAt !== null || a.imprevuAt !== null
        ? imprevus.some((b) => a.startsAt < b.endsAt && a.endsAt > b.startsAt)
        : false,
  );
}

// ---------------------------------------------------------------------------
// Blocages et imprévu
// ---------------------------------------------------------------------------

export type BlockResult = { ok: true } | { ok: false; reason: 'plage_invalide' } | { ok: false; reason: 'rdv_existants'; count: number };

async function countActiveOverlaps(db: Db, barberId: string, start: Date, end: Date): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(appointments)
    .where(
      and(
        eq(appointments.barberId, barberId),
        inArray(appointments.status, [...UPCOMING_STATUSES]),
        lt(appointments.startsAt, end),
        gt(appointments.endsAt, start),
      ),
    );
  return row?.n ?? 0;
}

/**
 * Bloquer un créneau ou poser un jour off. Refusé s'il y a déjà un RDV sur la plage : le barber
 * doit alors passer par « Imprévu », qui lui montre les clients à prévenir.
 * (Les blocages ne font pas partie de la contrainte anti double réservation : d'où ce contrôle.)
 */
export async function blockRange(
  db: Db,
  opts: { barberId: string; kind: 'bloque' | 'jour_off'; start: Date; end: Date; reason?: string | null },
): Promise<BlockResult> {
  if (!(opts.start < opts.end)) return { ok: false, reason: 'plage_invalide' };
  const count = await countActiveOverlaps(db, opts.barberId, opts.start, opts.end);
  if (count > 0) return { ok: false, reason: 'rdv_existants', count };
  await db.insert(timeBlocks).values({
    barberId: opts.barberId,
    kind: opts.kind,
    startsAt: opts.start,
    endsAt: opts.end,
    reason: opts.reason?.trim().slice(0, 100) || null,
  });
  return { ok: true };
}

/**
 * Imprévu : la plage est bloquée tout de suite (plus aucune réservation dessus). Les RDV déjà
 * pris restent valables tant que le barber n'a pas prévenu le client : c'est en cochant
 * « prévenu » qu'il annule le RDV.
 */
export async function declareImprevu(
  db: Db,
  opts: { barberId: string; start: Date; end: Date; reason?: string | null },
): Promise<{ ok: true; affected: number } | { ok: false; reason: 'plage_invalide' }> {
  if (!(opts.start < opts.end)) return { ok: false, reason: 'plage_invalide' };
  await db.insert(timeBlocks).values({
    barberId: opts.barberId,
    kind: 'imprevu',
    startsAt: opts.start,
    endsAt: opts.end,
    reason: opts.reason?.trim().slice(0, 100) || null,
  });
  return { ok: true, affected: await countActiveOverlaps(db, opts.barberId, opts.start, opts.end) };
}

/** Supprime un blocage (créneau bloqué, jour off ou imprévu) de ce barber. Renvoie sa plage, ou null s'il n'existe pas. */
export async function removeBlock(db: Db, opts: { barberId: string; blockId: string }): Promise<{ startsAt: Date; endsAt: Date } | null> {
  const rows = await db
    .delete(timeBlocks)
    .where(and(eq(timeBlocks.id, opts.blockId), eq(timeBlocks.barberId, opts.barberId)))
    .returning({ startsAt: timeBlocks.startsAt, endsAt: timeBlocks.endsAt });
  return rows[0] ?? null;
}

/**
 * Case « prévenu » d'un client touché par un imprévu : le RDV est annulé (par le barber) et
 * la date est notée. Seulement pour un RDV actif de ce barber qui chevauche un imprévu.
 */
export async function markImprevuNotified(db: Db, opts: { barberId: string; appointmentId: string }): Promise<boolean> {
  const rows = await db
    .update(appointments)
    .set({ status: 'annule', cancelledAt: sql`now()`, cancelledBy: 'barber', imprevuNotifiedAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        eq(appointments.id, opts.appointmentId),
        eq(appointments.barberId, opts.barberId),
        inArray(appointments.status, [...UPCOMING_STATUSES]),
        sql`exists (select 1 from ${timeBlocks} where ${timeBlocks.barberId} = ${opts.barberId}
              and ${timeBlocks.kind} = 'imprevu'
              and ${timeBlocks.startsAt} < ${appointments.endsAt} and ${timeBlocks.endsAt} > ${appointments.startsAt})`,
      ),
    )
    .returning({ id: appointments.id });
  return rows.length > 0;
}

// ---------------------------------------------------------------------------
// Venu / lapin
// ---------------------------------------------------------------------------

export type Attendance = 'honore' | 'lapin';

/** Un « lapin » se pose de l'heure du RDV jusqu'à 24 h après (ensuite le RDV est marqué honoré tout seul). */
export const LAPIN_WINDOW_MS = 24 * 60 * 60_000;

/**
 * Le client est venu (honoré) ou n'est pas venu (lapin). Possible seulement une fois l'heure du
 * RDV passée ; un lapin seulement jusqu'à 24 h après. On peut corriger (venu ↔ lapin) : les
 * compteurs du client suivent. Un lapin compte comme une annulation tardive (`late_cancel_count`) :
 * le client n'est plus un « habitué fiable ». Ces compteurs servent au PS avis Google (3 RDV
 * honorés) et aux rappels (5 RDV honorés, aucune annulation tardive).
 */
export async function setAttendance(
  db: Db,
  opts: { barberId: string; appointmentId: string; outcome: Attendance; now: Date },
): Promise<'ok' | 'introuvable' | 'trop_tot' | 'trop_tard' | 'conflit'> {
  try {
    return await db.transaction(async (tx) => {
      const [a] = await tx
        .select({ status: appointments.status, startsAt: appointments.startsAt, clientId: appointments.clientId })
        .from(appointments)
        .where(and(eq(appointments.id, opts.appointmentId), eq(appointments.barberId, opts.barberId)))
        .for('update');
      if (!a || !['confirme', 'non_confirme', 'honore', 'lapin'].includes(a.status)) return 'introuvable';
      if (a.startsAt > opts.now) return 'trop_tot';
      if (a.status === opts.outcome) return 'ok';
      if (opts.outcome === 'lapin' && opts.now.getTime() - a.startsAt.getTime() > LAPIN_WINDOW_MS) return 'trop_tard';
      await tx
        .update(appointments)
        .set({ status: opts.outcome, noShowAt: opts.outcome === 'lapin' ? opts.now : null, updatedAt: sql`now()` })
        .where(eq(appointments.id, opts.appointmentId));
      if (a.clientId) {
        const honored = (opts.outcome === 'honore' ? 1 : 0) - (a.status === 'honore' ? 1 : 0);
        const noShow = (opts.outcome === 'lapin' ? 1 : 0) - (a.status === 'lapin' ? 1 : 0);
        await tx
          .update(clients)
          .set({
            honoredCount: sql`greatest(0, ${clients.honoredCount} + ${honored})`,
            noShowCount: sql`greatest(0, ${clients.noShowCount} + ${noShow})`,
            lateCancelCount: sql`greatest(0, ${clients.lateCancelCount} + ${noShow})`,
          })
          .where(eq(clients.id, a.clientId));
      }
      return 'ok';
    });
  } catch (err) {
    // Lapin → venu alors qu'un autre RDV a été pris entre-temps sur la place libérée.
    if (isOverlapError(err)) return 'conflit';
    throw err;
  }
}

/**
 * 24 h après l'heure du RDV : « honoré », sauf si le barber a posé un lapin (ou « venu » lui-même,
 * auquel cas le RDV n'est plus « confirme » / « non_confirme » et rien ne change).
 */
export async function autoHonor(db: Db, opts: { appointmentId: string }): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(appointments)
      .set({ status: 'honore', updatedAt: sql`now()` })
      .where(and(eq(appointments.id, opts.appointmentId), inArray(appointments.status, [...UPCOMING_STATUSES])))
      .returning({ clientId: appointments.clientId });
    const clientId = rows[0]?.clientId;
    if (rows.length === 0) return false;
    if (clientId) await tx.update(clients).set({ honoredCount: sql`${clients.honoredCount} + 1` }).where(eq(clients.id, clientId));
    return true;
  });
}

// ---------------------------------------------------------------------------
// Occupation du fauteuil (seule chose que le gérant voit d'un loueur)
// ---------------------------------------------------------------------------

type Interval = [number, number];

function merge(intervals: Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const out: Interval[] = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

function subtract(base: Interval[], minus: Interval[]): Interval[] {
  let out = base;
  for (const [ms, me] of merge(minus)) {
    out = out.flatMap(([s, e]): Interval[] => {
      if (me <= s || ms >= e) return [[s, e]];
      const parts: Interval[] = [];
      if (ms > s) parts.push([s, ms]);
      if (me < e) parts.push([me, e]);
      return parts;
    });
  }
  return out;
}

const total = (xs: Interval[]) => xs.reduce((n, [s, e]) => n + (e - s), 0);
const clip = (xs: Interval[], within: Interval[]) =>
  within.flatMap(([ws, we]) => xs.map(([s, e]): Interval => [Math.max(s, ws), Math.min(e, we)]).filter(([s, e]) => s < e));

type Occupancy = { openMinutes: number; bookedMinutes: number; percent: number | null };

/** Occupation sur `days` jours à partir de `fromDay` (écran du gérant). */
export function occupancy(db: Db, opts: { barberId: string; fromDay: string; days: number }): Promise<Occupancy> {
  return occupancyBetween(db, { barberId: opts.barberId, from: parisDateTime(opts.fromDay, 0), to: parisDateTime(addDays(opts.fromDay, opts.days), 0) });
}

/**
 * Occupation entre deux instants : minutes des RDV réservés ou honorés (ni annulés, ni lapins) ÷
 * minutes d'ouverture (horaires, moins pauses, créneaux bloqués, jours off et imprévus). Un RDV ne
 * compte que pour sa partie dans les horaires. Aucune donnée client.
 */
export async function occupancyBetween(db: Db, opts: { barberId: string; from: Date; to: Date }): Promise<Occupancy> {
  const { from, to } = opts;
  const [hours, blocks, appts] = await Promise.all([
    db.select().from(workingHours).where(eq(workingHours.barberId, opts.barberId)),
    db
      .select({ s: timeBlocks.startsAt, e: timeBlocks.endsAt })
      .from(timeBlocks)
      .where(and(eq(timeBlocks.barberId, opts.barberId), lt(timeBlocks.startsAt, to), gt(timeBlocks.endsAt, from))),
    db
      .select({ s: appointments.startsAt, e: appointments.endsAt })
      .from(appointments)
      .where(
        and(
          eq(appointments.barberId, opts.barberId),
          inArray(appointments.status, [...BUSY_STATUSES]),
          lt(appointments.startsAt, to),
          gt(appointments.endsAt, from),
        ),
      ),
  ]);
  const open: Interval[] = [];
  const lastDay = parisDate(new Date(to.getTime() - 1));
  for (let day = parisDate(from); day <= lastDay; day = addDays(day, 1)) {
    for (const h of hours.filter((x) => x.weekday === isoWeekday(day))) {
      open.push([
        parisDateTime(day, timeToMinutes(h.startTime)).getTime(),
        parisDateTime(day, timeToMinutes(h.endTime)).getTime(),
      ]);
    }
  }
  const within: Interval[] = [[from.getTime(), to.getTime()]];
  const available = subtract(clip(merge(open), within), blocks.map((b): Interval => [b.s.getTime(), b.e.getTime()]));
  const booked = clip(merge(appts.map((a): Interval => [a.s.getTime(), a.e.getTime()])), available);
  const openMinutes = Math.round(total(available) / 60_000);
  const bookedMinutes = Math.round(total(booked) / 60_000);
  return { openMinutes, bookedMinutes, percent: openMinutes > 0 ? Math.round((bookedMinutes * 100) / openMinutes) : null };
}

