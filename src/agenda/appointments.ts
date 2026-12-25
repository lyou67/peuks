/**
 * Écritures sur les RDV : créer (au « Oui »), déplacer (« Modifier »), annuler.
 * La règle « jamais deux RDV qui se chevauchent » est garantie par Postgres (contrainte
 * d'exclusion) : si deux clients valident le même créneau en même temps, le second reçoit
 * l'erreur 23P01, traduite ici en `{ ok: false, reason: 'pris' }`.
 */
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { isOverlapError } from '../db/errors.js';
import { appointments, barbers, clients, services } from '../db/schema.js';
import { isLateCancel } from '../reminders/rules.js';

/** Statuts d'un RDV que le client peut encore modifier ou annuler. */
export const UPCOMING_STATUSES = ['confirme', 'non_confirme'] as const;

export interface UpcomingAppointment {
  id: string;
  startsAt: Date;
  endsAt: Date;
  serviceId: string | null;
  serviceName: string | null;
  priceCents: number;
  barberId: string;
  barberName: string;
  /** Suppléments déjà compris dans ce RDV (gardés s'il est déplacé avec la même prestation). */
  supplementNames: string | null;
  supplementMinutes: number;
  supplementCents: number;
}

/**
 * RDV à venir d'un client, du plus proche au plus lointain. Sans `barberId` : tous ceux pris sur
 * son numéro, y compris chez un collègue.
 */
export async function listUpcomingAppointments(
  db: Db,
  opts: { clientId: string; barberId?: string; now: Date },
): Promise<UpcomingAppointment[]> {
  return db
    .select({
      id: appointments.id,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      serviceId: appointments.serviceId,
      serviceName: services.name,
      priceCents: appointments.priceCents,
      barberId: appointments.barberId,
      barberName: barbers.firstName,
      supplementNames: appointments.supplementNames,
      supplementMinutes: appointments.supplementMinutes,
      supplementCents: appointments.supplementCents,
    })
    .from(appointments)
    .innerJoin(barbers, eq(barbers.id, appointments.barberId))
    .leftJoin(services, eq(services.id, appointments.serviceId))
    .where(
      and(
        eq(appointments.clientId, opts.clientId),
        opts.barberId ? eq(appointments.barberId, opts.barberId) : undefined,
        inArray(appointments.status, [...UPCOMING_STATUSES]),
        gt(appointments.startsAt, opts.now),
      ),
    )
    .orderBy(asc(appointments.startsAt));
}

export interface SlotChoice {
  serviceId: string;
  startsAt: Date;
  /** Durée et prix en tout, suppléments compris. */
  durationMinutes: number;
  priceCents: number;
  /** Suppléments cochés dans le formulaire (nouveau RDV seulement). */
  supplements?: { names: string | null; minutes: number; cents: number };
}

export type WriteResult = { ok: true; appointmentId: string } | { ok: false; reason: 'pris' | 'introuvable' };

/** Crée le RDV, directement confirmé (le client vient de cliquer « Oui », ou « Je la prends » sur une offre). */
export async function createAppointment(
  db: Db,
  opts: SlotChoice & {
    barberId: string;
    clientId: string;
    source?: 'bot' | 'liste_attente' | 'report_collegue';
    /** Le barber complet (ou absent) qui a envoyé le client chez celui-ci. */
    referredFromBarberId?: string | null;
  },
): Promise<WriteResult> {
  try {
    const [row] = await db
      .insert(appointments)
      .values({
        barberId: opts.barberId,
        clientId: opts.clientId,
        serviceId: opts.serviceId,
        startsAt: opts.startsAt,
        endsAt: new Date(opts.startsAt.getTime() + opts.durationMinutes * 60_000),
        priceCents: opts.priceCents,
        status: 'confirme',
        source: opts.source ?? 'bot',
        referredFromBarberId: opts.referredFromBarberId ?? null,
        supplementNames: opts.supplements?.names ?? null,
        supplementMinutes: opts.supplements?.minutes ?? 0,
        supplementCents: opts.supplements?.cents ?? 0,
        confirmedAt: sql`now()`,
      })
      .returning({ id: appointments.id });
    if (!row) throw new Error('Insertion du RDV impossible');
    return { ok: true, appointmentId: row.id };
  } catch (err) {
    if (isOverlapError(err)) return { ok: false, reason: 'pris' };
    throw err;
  }
}

/**
 * Déplace un RDV existant (même ligne) : l'ancien créneau n'est libéré que si le nouveau est
 * bien pris, puisque tout se fait en une seule écriture. Une modification n'est donc pas
 * comptée comme une annulation dans le bilan.
 */
export async function rescheduleAppointment(
  db: Db,
  opts: SlotChoice & { appointmentId: string; clientId: string; now: Date },
): Promise<WriteResult> {
  try {
    const rows = await db
      .update(appointments)
      .set({
        serviceId: opts.serviceId,
        startsAt: opts.startsAt,
        endsAt: new Date(opts.startsAt.getTime() + opts.durationMinutes * 60_000),
        priceCents: opts.priceCents,
        status: 'confirme',
        confirmedAt: sql`now()`,
        movedAt: opts.now,
        // Une autre prestation : les suppléments de l'ancienne ne suivent pas.
        supplementNames: sql`case when ${appointments.serviceId} = ${opts.serviceId} then ${appointments.supplementNames} end`,
        supplementMinutes: sql`case when ${appointments.serviceId} = ${opts.serviceId} then ${appointments.supplementMinutes} else 0 end`,
        supplementCents: sql`case when ${appointments.serviceId} = ${opts.serviceId} then ${appointments.supplementCents} else 0 end`,
        finishedAt: null,
        measuredMinutes: null,
        // Nouvelle heure : tout ce qui concernait le retard de l'ancienne ne vaut plus.
        notifiedShiftMinutes: 0,
        clientLateMinutes: null,
        clientLateReportedAt: null,
        clientLateDecision: null,
        clientLateDecidedAt: null,
        passAfterAppointmentId: null,
        barberChangeAt: null,
        barberChangeFrom: null,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(appointments.id, opts.appointmentId),
          eq(appointments.clientId, opts.clientId),
          inArray(appointments.status, [...UPCOMING_STATUSES]),
          gt(appointments.startsAt, opts.now),
        ),
      )
      .returning({ id: appointments.id });
    return rows[0] ? { ok: true, appointmentId: rows[0].id } : { ok: false, reason: 'introuvable' };
  } catch (err) {
    if (isOverlapError(err)) return { ok: false, reason: 'pris' };
    throw err;
  }
}

/**
 * Annulation par le client. Le créneau redevient libre aussitôt.
 * À moins de `lateCancelHours` heures du RDV, c'est une annulation tardive : elle est comptée sur
 * le client (`late_cancel_count`), ce qui le retire des « habitués fiables ». Seul le client qui
 * annule lui-même est compté : jamais un imprévu ou une annulation du barber.
 */
export async function cancelAppointment(
  db: Db,
  opts: { appointmentId: string; clientId: string; now: Date; lateCancelHours?: number },
): Promise<WriteResult & { late?: boolean }> {
  const rows = await db
    .update(appointments)
    .set({ status: 'annule', cancelledAt: sql`now()`, cancelledBy: 'client', barberChangeAt: null, barberChangeFrom: null, updatedAt: sql`now()` })
    .where(
      and(
        eq(appointments.id, opts.appointmentId),
        eq(appointments.clientId, opts.clientId),
        inArray(appointments.status, [...UPCOMING_STATUSES]),
        gt(appointments.startsAt, opts.now),
      ),
    )
    .returning({ id: appointments.id, startsAt: appointments.startsAt });
  const row = rows[0];
  if (!row) return { ok: false, reason: 'introuvable' };
  const late = isLateCancel(row.startsAt, opts.now, opts.lateCancelHours ?? 3);
  if (late) await db.update(clients).set({ lateCancelCount: sql`${clients.lateCancelCount} + 1` }).where(eq(clients.id, opts.clientId));
  return { ok: true, appointmentId: row.id, late };
}
