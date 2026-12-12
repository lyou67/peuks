/**
 * Écritures sur les RDV : créer (au « Oui »), déplacer (« Modifier »), annuler.
 * La règle « jamais deux RDV qui se chevauchent » est garantie par Postgres (contrainte
 * d'exclusion) : si deux clients valident le même créneau en même temps, le second reçoit
 * l'erreur 23P01, traduite ici en `{ ok: false, reason: 'pris' }`.
 */
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { isOverlapError } from '../db/errors.js';
import { appointments, services } from '../db/schema.js';

/** Statuts d'un RDV que le client peut encore modifier ou annuler. */
export const UPCOMING_STATUSES = ['confirme', 'non_confirme'] as const;

export interface UpcomingAppointment {
  id: string;
  startsAt: Date;
  endsAt: Date;
  serviceId: string | null;
  serviceName: string | null;
  priceCents: number;
}

/** RDV à venir d'un client chez ce barber, du plus proche au plus lointain. */
export async function listUpcomingAppointments(
  db: Db,
  opts: { clientId: string; barberId: string; now: Date },
): Promise<UpcomingAppointment[]> {
  return db
    .select({
      id: appointments.id,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      serviceId: appointments.serviceId,
      serviceName: services.name,
      priceCents: appointments.priceCents,
    })
    .from(appointments)
    .leftJoin(services, eq(services.id, appointments.serviceId))
    .where(
      and(
        eq(appointments.clientId, opts.clientId),
        eq(appointments.barberId, opts.barberId),
        inArray(appointments.status, [...UPCOMING_STATUSES]),
        gt(appointments.startsAt, opts.now),
      ),
    )
    .orderBy(asc(appointments.startsAt));
}

export interface SlotChoice {
  serviceId: string;
  startsAt: Date;
  durationMinutes: number;
  priceCents: number;
}

export type WriteResult = { ok: true; appointmentId: string } | { ok: false; reason: 'pris' | 'introuvable' };

/** Crée le RDV, directement confirmé (le client vient de cliquer « Oui »). */
export async function createAppointment(
  db: Db,
  opts: SlotChoice & { barberId: string; clientId: string },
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
        source: 'bot',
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

/** Annulation par le client. Le créneau redevient libre aussitôt. */
export async function cancelAppointment(
  db: Db,
  opts: { appointmentId: string; clientId: string; now: Date },
): Promise<WriteResult> {
  const rows = await db
    .update(appointments)
    .set({ status: 'annule', cancelledAt: sql`now()`, cancelledBy: 'client', updatedAt: sql`now()` })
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
}
