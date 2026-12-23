/**
 * Effacement des données d'un client sur demande (CLAUDE.md §7), à partir de son numéro.
 *
 * Effacé : sa fiche sur tous les numéros Peuks (avec ses inscriptions en liste d'attente, ses offres
 * et son parcours), et le prénom et le numéro saisis à la main par un barber sur ses RDV.
 * Gardé, sans lien avec lui : ses RDV (heure, prestation, prix) et les messages envoyés, pour les
 * chiffres et le suivi des coûts.
 *
 * Toute nouvelle donnée personnelle (et une future purge à durée fixe) doit passer par ici.
 */
import { and, asc, eq, gt, inArray, or, sql } from 'drizzle-orm';
import { UPCOMING_STATUSES } from '../agenda/appointments.js';
import type { Db } from '../db/client.js';
import { appointments, barbers, clients } from '../db/schema.js';

export interface EraseReport {
  /** Fiches client (une par numéro Peuks auquel il a écrit). */
  clients: number;
  /** RDV rendus anonymes. */
  appointments: number;
  /** Parmi eux, ceux encore à venir : ils restent sur le planning, à voir avec le barber. */
  upcoming: { startsAt: Date; barberName: string }[];
}

/** `waId` : le numéro au format WhatsApp (33612345678). Sans `apply`, rien n'est écrit. */
export async function eraseClient(db: Db, opts: { waId: string; now: Date; apply: boolean }): Promise<EraseReport> {
  return db.transaction(async (tx) => {
    const found = await tx.select({ id: clients.id }).from(clients).where(eq(clients.waId, opts.waId));
    const ids = found.map((c) => c.id);
    const his = or(eq(appointments.manualPhone, opts.waId), ids.length > 0 ? inArray(appointments.clientId, ids) : undefined)!;
    const rows = await tx.select({ id: appointments.id }).from(appointments).where(his);
    const upcoming = await tx
      .select({ startsAt: appointments.startsAt, barberName: barbers.firstName })
      .from(appointments)
      .innerJoin(barbers, eq(barbers.id, appointments.barberId))
      .where(and(his, inArray(appointments.status, [...UPCOMING_STATUSES]), gt(appointments.startsAt, opts.now)))
      .orderBy(asc(appointments.startsAt));
    if (opts.apply) {
      if (rows.length > 0) {
        await tx
          .update(appointments)
          .set({ manualFirstName: null, manualPhone: null, barberChangeAt: null, barberChangeFrom: null, updatedAt: sql`now()` })
          .where(inArray(appointments.id, rows.map((r) => r.id)));
      }
      if (ids.length > 0) await tx.delete(clients).where(inArray(clients.id, ids));
    }
    return { clients: ids.length, appointments: rows.length, upcoming };
  });
}
