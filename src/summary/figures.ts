/**
 * Les chiffres du bilan d'un ou plusieurs barbers (CLAUDE.md §4.9). Uniquement des comptages de
 * lignes en base sur la période [from, to[, jamais d'estimation.
 */
import { and, eq, gte, inArray, lt, ne, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { appointments, clients, outboundMessages, whatsappNumbers } from '../db/schema.js';
import type { Period } from './period.js';

export interface Figures {
  /** RDV pris par Peuks : créés dans la période (bot, liste d'attente, chez un collègue). */
  rdv: number;
  /** Annulés par le client dans la période, au moins LATE_CANCEL_HOURS h avant le RDV. */
  annulations: number;
  /** RDV pris par « Je la prends » dans la période et pas réannulés : nombre… */
  places: number;
  /** … et somme de leurs prix. */
  placesCents: number;
  /** Clients du numéro de ce barber qui ont pris RDV chez un AUTRE barber (imprévu, « peu importe »). */
  collegue: number;
  /** RDV pour lesquels une alerte de retard est partie au client. */
  retards: number;
  /** « Lapin » posés dans la période. */
  lapins: number;
}

export const NO_FIGURES: Readonly<Figures> = { rdv: 0, annulations: 0, places: 0, placesCents: 0, collegue: 0, retards: 0, lapins: 0 };

export const isEmpty = (f: Figures) => f.rdv + f.annulations + f.places + f.collegue + f.retards + f.lapins === 0;

const BY_PEUKS = ['bot', 'liste_attente', 'report_collegue'] as const;
const count = sql<number>`count(*)::int`;

export async function loadFigures(
  db: Db,
  opts: { barberIds: string[]; period: Period; lateCancelHours: number },
): Promise<Figures> {
  if (opts.barberIds.length === 0) return { ...NO_FIGURES };
  const { from, to } = opts.period;
  const mine = inArray(appointments.barberId, opts.barberIds);
  const created = and(gte(appointments.createdAt, from), lt(appointments.createdAt, to));

  // L'une après l'autre : le pooler Supabase n'aime pas les rafales de requêtes.
  const [booked] = await db
    .select({ n: count })
    .from(appointments)
    .where(and(mine, created, inArray(appointments.source, [...BY_PEUKS])));

  const [cancelled] = await db
    .select({ n: count })
    .from(appointments)
    .where(
      and(
        mine,
        eq(appointments.status, 'annule'),
        eq(appointments.cancelledBy, 'client'),
        gte(appointments.cancelledAt, from),
        lt(appointments.cancelledAt, to),
        sql`${appointments.startsAt} - ${appointments.cancelledAt} >= make_interval(hours => ${opts.lateCancelHours}::int)`,
      ),
    );

  const [refilled] = await db
    .select({ n: count, cents: sql<number>`coalesce(sum(${appointments.priceCents}), 0)::int` })
    .from(appointments)
    .where(and(mine, created, eq(appointments.source, 'liste_attente'), ne(appointments.status, 'annule')));

  // Attribué au barber du numéro sur lequel le client écrit, pas à celui qui le coupe.
  const [sentAway] = await db
    .select({ n: sql<number>`count(distinct ${appointments.clientId})::int` })
    .from(appointments)
    .innerJoin(clients, eq(clients.id, appointments.clientId))
    .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, clients.whatsappNumberId))
    .where(
      and(
        created,
        inArray(appointments.source, ['liste_attente', 'report_collegue']),
        inArray(whatsappNumbers.barberId, opts.barberIds),
        ne(appointments.barberId, whatsappNumbers.barberId),
      ),
    );

  const [warned] = await db
    .select({ n: sql<number>`count(distinct ${outboundMessages.appointmentId})::int` })
    .from(outboundMessages)
    .innerJoin(appointments, eq(appointments.id, outboundMessages.appointmentId))
    .where(
      and(
        mine,
        eq(outboundMessages.purpose, 'alerte_retard'),
        // « Tu peux venir plus tôt » (retard_plus_tot) n'est pas une alerte de retard.
        inArray(outboundMessages.messageKey, ['alerte_retard', 'peuks_alerte_retard']),
        inArray(outboundMessages.status, ['sent', 'delivered', 'read', 'simule']),
        gte(outboundMessages.createdAt, from),
        lt(outboundMessages.createdAt, to),
      ),
    );

  // Date du clic « Lapin » (les lapins d'avant la migration 0009 n'en ont pas : heure du RDV).
  const signalledAt = sql`coalesce(${appointments.noShowAt}, ${appointments.startsAt})`;
  const [noShows] = await db
    .select({ n: count })
    .from(appointments)
    .where(
      and(
        mine,
        eq(appointments.status, 'lapin'),
        sql`${signalledAt} >= ${from.toISOString()}::timestamptz`,
        sql`${signalledAt} < ${to.toISOString()}::timestamptz`,
      ),
    );

  return {
    rdv: booked?.n ?? 0,
    annulations: cancelled?.n ?? 0,
    places: refilled?.n ?? 0,
    placesCents: refilled?.cents ?? 0,
    collegue: sentAway?.n ?? 0,
    retards: warned?.n ?? 0,
    lapins: noShows?.n ?? 0,
  };
}
