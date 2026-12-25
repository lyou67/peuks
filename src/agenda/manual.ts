/**
 * RDV ajouté à la main par le barber (papier, téléphone, au salon), source « barber ».
 *
 * - Pas de délai minimum ; hors des horaires et plus tôt dans la journée acceptés. Jamais sur un
 *   créneau bloqué, et la contrainte d'exclusion interdit la double réservation comme pour le bot.
 * - Un client n'est relié (et donc prévenu) que s'il a DÉJÀ écrit à un numéro Peuks où ce barber
 *   peut lui répondre. Sinon on garde le numéro saisi : aucun message, « pas de rappel ». S'il écrit
 *   plus tard, ses RDV à venir sont reliés à sa fiche.
 * - Seuls ces RDV se déplacent ou s'annulent depuis l'écran. Le client à prévenir est suivi par les
 *   colonnes `barber_change_*` (envoi : agenda/barber-change.ts).
 */
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from '../db/client.js';
import { isOverlapError } from '../db/errors.js';
import { appointments, barbers, clients, services, timeBlocks, whatsappNumbers } from '../db/schema.js';
import { planAppointmentJobs } from '../reminders/jobs.js';
import { enqueueFreedSlot } from '../waitlist/offers.js';
import { UPCOMING_STATUSES } from './appointments.js';
import { enqueueBarberChange } from './barber-change.js';
import { clientName, clientPhone } from './display.js';
import { loadClientMinutes } from './durations.js';
import { pickSupplements } from './settings.js';
import { addDays, parisDate } from './time.js';

export const MANUAL_NAME_MAX = 40;
export const MANUAL_MAX_DAYS_AHEAD = 365;

export type ManualError = 'prenom' | 'prestation' | 'date' | 'bloque' | 'pris' | 'introuvable';

/** Pas avant aujourd'hui (heure de Paris), pas au-delà d'un an. */
function dateAllowed(startsAt: Date, now: Date): boolean {
  const day = parisDate(startsAt);
  const today = parisDate(now);
  return day >= today && day <= addDays(today, MANUAL_MAX_DAYS_AHEAD);
}

/** Les blocages ne font pas partie de la contrainte d'exclusion : contrôle à part. */
async function isBlocked(db: Db, barberId: string, start: Date, end: Date): Promise<boolean> {
  const [hit] = await db
    .select({ id: timeBlocks.id })
    .from(timeBlocks)
    .where(and(eq(timeBlocks.barberId, barberId), lt(timeBlocks.startsAt, end), gt(timeBlocks.endsAt, start)))
    .limit(1);
  return hit !== undefined;
}

/**
 * La fiche client de ce numéro, si ce barber peut la joindre : écrite sur SON numéro, ou (salarié,
 * apprenti) sur un numéro du salon. Un loueur : ses numéros seulement. Contact exclu : jamais.
 */
export async function findReachableClient(db: Db, opts: { barberId: string; waId: string }): Promise<string | null> {
  const owner = alias(barbers, 'number_owner');
  const [row] = await db
    .select({ id: clients.id })
    .from(clients)
    .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, clients.whatsappNumberId))
    .leftJoin(owner, eq(owner.id, whatsappNumbers.barberId))
    .innerJoin(barbers, eq(barbers.id, opts.barberId))
    .where(
      and(
        eq(clients.waId, opts.waId),
        eq(clients.excluded, false),
        eq(whatsappNumbers.active, true),
        or(
          eq(whatsappNumbers.barberId, barbers.id),
          and(
            ne(barbers.status, 'loueur'),
            or(
              eq(whatsappNumbers.salonId, barbers.salonId),
              // Numéro d'un salarié parti : c'est redevenu un numéro du salon.
              and(eq(owner.salonId, barbers.salonId), eq(owner.active, false), ne(owner.status, 'loueur')),
            ),
          ),
        ),
      ),
    )
    .orderBy(sql`${clients.lastMessageAt} desc nulls last`, desc(clients.createdAt))
    .limit(1);
  return row?.id ?? null;
}

export async function addManualAppointment(
  db: Db,
  opts: {
    barberId: string;
    serviceId: string;
    supplementIds?: string[];
    startsAt: Date;
    firstName: string;
    phone: string | null;
    now: Date;
  },
): Promise<{ ok: true; appointmentId: string; linked: boolean } | { ok: false; reason: ManualError }> {
  const firstName = opts.firstName.trim().replace(/\s+/g, ' ');
  if (!firstName || [...firstName].length > MANUAL_NAME_MAX) return { ok: false, reason: 'prenom' };
  if (!dateAllowed(opts.startsAt, opts.now)) return { ok: false, reason: 'date' };
  const [service] = await db
    .select({ durationMinutes: services.durationMinutes, priceCents: services.priceCents })
    .from(services)
    .where(and(eq(services.id, opts.serviceId), eq(services.barberId, opts.barberId), eq(services.active, true)));
  if (!service) return { ok: false, reason: 'prestation' };
  const extra = await pickSupplements(db, opts.barberId, opts.supplementIds ?? []);
  if (!extra) return { ok: false, reason: 'prestation' };
  const clientId = opts.phone ? await findReachableClient(db, { barberId: opts.barberId, waId: opts.phone }) : null;
  const own = clientId ? (await loadClientMinutes(db, clientId, [opts.serviceId])).get(opts.serviceId) : undefined;
  const endsAt = new Date(opts.startsAt.getTime() + ((own ?? service.durationMinutes) + extra.minutes) * 60_000);
  if (await isBlocked(db, opts.barberId, opts.startsAt, endsAt)) return { ok: false, reason: 'bloque' };

  let id: string;
  try {
    const [row] = await db
      .insert(appointments)
      .values({
        barberId: opts.barberId,
        clientId,
        serviceId: opts.serviceId,
        startsAt: opts.startsAt,
        endsAt,
        priceCents: service.priceCents + extra.cents,
        supplementNames: extra.names,
        supplementMinutes: extra.minutes,
        supplementCents: extra.cents,
        status: 'confirme',
        source: 'barber',
        confirmedAt: opts.now,
        manualFirstName: firstName,
        manualPhone: clientId ? null : opts.phone,
      })
      .returning({ id: appointments.id });
    id = row!.id;
  } catch (err) {
    if (isOverlapError(err)) return { ok: false, reason: 'pris' };
    throw err;
  }
  // Planifié même sans fiche client : « honoré » marche sans, et le client peut écrire avant le rappel.
  await planAppointmentJobs(db, { appointmentId: id, now: opts.now });
  return { ok: true, appointmentId: id, linked: clientId !== null };
}

/**
 * Un client écrit : ses RDV à venir saisis à la main avec son numéro sont reliés à sa fiche (le
 * numéro saisi est alors effacé, la fiche le porte). `numberBarberId` null = numéro du salon.
 */
export async function attachManualAppointments(
  db: Db,
  opts: { clientId: string; waId: string; salonId: string; numberBarberId: string | null; now: Date },
): Promise<number> {
  const scope = opts.numberBarberId
    ? eq(appointments.barberId, opts.numberBarberId)
    : inArray(
        appointments.barberId,
        db.select({ id: barbers.id }).from(barbers).where(and(eq(barbers.salonId, opts.salonId), ne(barbers.status, 'loueur'))),
      );
  const rows = await db
    .update(appointments)
    .set({ clientId: opts.clientId, manualPhone: null, updatedAt: sql`now()` })
    .where(
      and(
        isNull(appointments.clientId),
        eq(appointments.manualPhone, opts.waId),
        inArray(appointments.status, [...UPCOMING_STATUSES]),
        gt(appointments.startsAt, opts.now),
        scope,
      ),
    )
    .returning({ id: appointments.id });
  return rows.length;
}

export interface ManualAppointment {
  id: string;
  startsAt: Date;
  endsAt: Date;
  status: (typeof appointments.$inferSelect)['status'];
  serviceName: string | null;
  supplementNames: string | null;
  priceCents: number;
  clientFirstName: string | null;
  clientWaId: string | null;
  /** Relié à une fiche client : Peuks peut lui écrire. */
  linked: boolean;
}

/** Un RDV saisi à la main, encore à venir ou du jour, que ce barber peut déplacer ou annuler. */
export async function findManualAppointment(db: Db, opts: { barberId: string; appointmentId: string }): Promise<ManualAppointment | null> {
  const [a] = await db
    .select({
      id: appointments.id,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      status: appointments.status,
      serviceName: services.name,
      supplementNames: appointments.supplementNames,
      priceCents: appointments.priceCents,
      clientFirstName: clientName,
      clientWaId: clientPhone,
      clientId: appointments.clientId,
    })
    .from(appointments)
    .leftJoin(clients, eq(clients.id, appointments.clientId))
    .leftJoin(services, eq(services.id, appointments.serviceId))
    .where(
      and(
        eq(appointments.id, opts.appointmentId),
        eq(appointments.barberId, opts.barberId),
        eq(appointments.source, 'barber'),
        inArray(appointments.status, [...UPCOMING_STATUSES]),
      ),
    );
  if (!a) return null;
  const { clientId, ...rest } = a;
  return { ...rest, linked: clientId !== null };
}

/** Le RDV visé, verrouillé, avec l'heure que le client connaît (celle d'avant un changement pas encore annoncé). */
async function lockForChange(db: Db, opts: { barberId: string; appointmentId: string }) {
  const [a] = await db
    .select()
    .from(appointments)
    .where(
      and(
        eq(appointments.id, opts.appointmentId),
        eq(appointments.barberId, opts.barberId),
        eq(appointments.source, 'barber'),
        inArray(appointments.status, [...UPCOMING_STATUSES]),
      ),
    )
    .for('update');
  if (!a) return null;
  const known = a.barberChangeAt && !a.barberChangeNotifiedAt && a.barberChangeFrom ? a.barberChangeFrom : a.startsAt;
  return { ...a, known };
}

const NOTHING_TO_TELL = { barberChangeAt: null, barberChangeFrom: null, barberChangeNotifiedAt: null };

export interface ChangeOptions {
  barberId: string;
  appointmentId: string;
  now: Date;
  /** Attente avant d'écrire au client : une erreur de saisie corrigée tout de suite ne l'inquiète pas. */
  groupingSeconds: number;
}

export async function moveByBarber(
  db: Db,
  opts: ChangeOptions & { startsAt: Date },
): Promise<{ ok: true } | { ok: false; reason: ManualError }> {
  if (!dateAllowed(opts.startsAt, opts.now)) return { ok: false, reason: 'date' };
  try {
    return await db.transaction(async (tx) => {
      const a = await lockForChange(tx, opts);
      if (!a) return { ok: false as const, reason: 'introuvable' as const };
      if (a.startsAt.getTime() === opts.startsAt.getTime()) return { ok: true as const };
      const endsAt = new Date(opts.startsAt.getTime() + (a.endsAt.getTime() - a.startsAt.getTime()));
      if (await isBlocked(tx, opts.barberId, opts.startsAt, endsAt)) return { ok: false as const, reason: 'bloque' as const };
      const tell = opts.startsAt > opts.now && opts.startsAt.getTime() !== a.known.getTime();
      await tx
        .update(appointments)
        .set({
          startsAt: opts.startsAt,
          endsAt,
          status: 'confirme',
          movedAt: opts.now,
          finishedAt: null,
          measuredMinutes: null,
          notifiedShiftMinutes: 0,
          clientLateMinutes: null,
          clientLateReportedAt: null,
          clientLateDecision: null,
          clientLateDecidedAt: null,
          passAfterAppointmentId: null,
          ...(tell ? { barberChangeAt: opts.now, barberChangeFrom: a.known, barberChangeNotifiedAt: null } : NOTHING_TO_TELL),
          updatedAt: sql`now()`,
        })
        .where(eq(appointments.id, a.id));
      await planAppointmentJobs(tx, { appointmentId: a.id, now: opts.now });
      // L'ancienne place se libère : liste d'attente (rien si elle est déjà passée).
      await enqueueFreedSlot(tx, { barberId: a.barberId, startsAt: a.startsAt, eventId: `${a.id}:b${opts.now.getTime()}`, excludeClientId: a.clientId }, opts.now);
      if (tell && a.clientId) await enqueueBarberChange(tx, { appointmentId: a.id, changeAt: opts.now, groupingSeconds: opts.groupingSeconds });
      return { ok: true as const };
    });
  } catch (err) {
    if (isOverlapError(err)) return { ok: false, reason: 'pris' };
    throw err;
  }
}

/** Annulation par le barber : jamais une annulation tardive du client. */
export async function cancelByBarber(db: Db, opts: ChangeOptions): Promise<{ ok: true } | { ok: false; reason: ManualError }> {
  return db.transaction(async (tx) => {
    const a = await lockForChange(tx, opts);
    if (!a) return { ok: false as const, reason: 'introuvable' as const };
    const tell = a.known > opts.now;
    await tx
      .update(appointments)
      .set({
        status: 'annule',
        cancelledAt: opts.now,
        cancelledBy: 'barber',
        ...(tell ? { barberChangeAt: opts.now, barberChangeFrom: a.known, barberChangeNotifiedAt: null } : NOTHING_TO_TELL),
        updatedAt: sql`now()`,
      })
      .where(eq(appointments.id, a.id));
    await enqueueFreedSlot(tx, { barberId: a.barberId, startsAt: a.startsAt, eventId: `${a.id}:b${opts.now.getTime()}`, excludeClientId: a.clientId }, opts.now);
    if (tell && a.clientId) await enqueueBarberChange(tx, { appointmentId: a.id, changeAt: opts.now, groupingSeconds: opts.groupingSeconds });
    return { ok: true as const };
  });
}

export interface PendingChange {
  id: string;
  kind: 'deplace' | 'annule';
  /** L'heure que le client connaît. */
  from: Date;
  startsAt: Date;
  changeAt: Date;
  clientFirstName: string | null;
  clientWaId: string | null;
}

/** Les clients de ce barber pas encore prévenus d'un déplacement ou d'une annulation. */
export async function listPendingChanges(db: Db, opts: { barberId: string; now: Date }): Promise<PendingChange[]> {
  const rows = await db
    .select({
      id: appointments.id,
      status: appointments.status,
      from: appointments.barberChangeFrom,
      startsAt: appointments.startsAt,
      changeAt: appointments.barberChangeAt,
      clientFirstName: clientName,
      clientWaId: clientPhone,
    })
    .from(appointments)
    .leftJoin(clients, eq(clients.id, appointments.clientId))
    .where(
      and(
        eq(appointments.barberId, opts.barberId),
        isNotNull(appointments.barberChangeAt),
        isNull(appointments.barberChangeNotifiedAt),
        or(
          and(eq(appointments.status, 'annule'), eq(appointments.cancelledBy, 'barber'), gt(appointments.barberChangeFrom, opts.now)),
          and(inArray(appointments.status, [...UPCOMING_STATUSES]), gt(appointments.startsAt, opts.now)),
        ),
      ),
    )
    .orderBy(asc(appointments.barberChangeFrom));
  return rows.map(({ status, from, changeAt, ...r }) => ({ ...r, kind: status === 'annule' ? 'annule' : 'deplace', from: from!, changeAt: changeAt! }));
}

/** Case « J'ai prévenu ». */
export async function markChangeNotified(db: Db, opts: { barberId: string; appointmentId: string; now: Date }): Promise<boolean> {
  const rows = await db
    .update(appointments)
    .set({ barberChangeNotifiedAt: opts.now, updatedAt: sql`now()` })
    .where(and(eq(appointments.id, opts.appointmentId), eq(appointments.barberId, opts.barberId), isNotNull(appointments.barberChangeAt), isNull(appointments.barberChangeNotifiedAt)))
    .returning({ id: appointments.id });
  return rows.length > 0;
}
