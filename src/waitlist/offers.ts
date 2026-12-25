/**
 * Liste d'attente : offres de places libérées (CLAUDE.md §4.4).
 *
 * Un créneau se libère (annulation, « J'annule », libération de 10h, RDV déplacé, blocage retiré) :
 * - vague 1 : l'offre part aux 3 premiers inscrits EN MÊME TEMPS (ordre d'inscription), valable 30 min ;
 * - vague 2, UNE SEULE FOIS : si personne n'a pris la place à la fin des 30 min et que le créneau
 *   commence dans plus de 2 h, l'offre part aux 3 inscrits suivants. Jamais de 3e vague ;
 * - jamais deux offres au même client pour le même créneau ; au plus 6 offres par créneau libéré
 *   (limite comptée à part des modèles payants, appliquée par smartSend) ;
 * - le premier qui clique « Je la prends » gagne : la contrainte d'exclusion Postgres tranche.
 *   Les autres reçoivent « déjà pris, tu restes sur la liste ».
 */
import { and, asc, eq, gt, inArray, isNull, lte, ne, notExists, or, sql, isNotNull, type SQL } from 'drizzle-orm';
import { createAppointment } from '../agenda/appointments.js';
import { findDaySlots, isSlotAvailable } from '../agenda/availability.js';
import { addDays, parisDate } from '../agenda/time.js';
import type { Clock } from '../clock.js';
import type { Db } from '../db/client.js';
import { isOverlapError } from '../db/errors.js';
import {
  barbers,
  clientDurations,
  clients,
  outboundMessages,
  salons,
  services,
  waitlistEntries,
  waitlistOffers,
  whatsappNumbers,
} from '../db/schema.js';
import { enqueue } from '../jobs/queue.js';
import type { JobHandler } from '../jobs/worker.js';
import { heure, jourCourt } from '../messages/fr.js';
import { offerButtonId } from '../reminders/ids.js';
import type { Policy } from '../reminders/rules.js';
import { receivesReferral } from '../referral/rules.js';
import type { Sender } from '../whatsapp/sender.js';
import { TEMPLATES } from '../whatsapp/templates.js';

export const FREED_SLOT_JOB = 'place_liberee';
export const OFFER_EXPIRE_JOB = 'offre_expire';

const MIN = 60_000;
/** Durée supposée d'une inscription sans prestation (prestation supprimée depuis). */
const DEFAULT_DURATION_MINUTES = 30;
/** La durée propre au client passe avant celle de la prestation (null : prestation supprimée). */
const bookingMinutes = sql<number | null>`coalesce(${clientDurations.minutes}, ${services.durationMinutes})`.mapWith(Number);
const ownDuration = and(eq(clientDurations.clientId, clients.id), eq(clientDurations.serviceId, services.id));

// ---------------------------------------------------------------------------
// Créneau libéré → tâche
// ---------------------------------------------------------------------------

/** Clé d'un créneau libéré : « barber@début#événement ». L'événement distingue deux libérations du même créneau. */
export const freedSlotKey = (barberId: string, startsAt: Date, eventId: string) => `${barberId}@${startsAt.toISOString()}#${eventId}`;

export interface FreedSlot {
  barberId: string;
  startsAt: Date;
  /** RDV ou blocage qui vient de se libérer (rend la clé unique). */
  eventId: string;
  /** Le client qui vient d'annuler ne reçoit pas l'offre de sa propre place. */
  excludeClientId?: string | null;
}

/** Planifie les offres pour un créneau qui vient de se libérer (vague 1, tout de suite). */
export async function enqueueFreedSlot(db: Db, slot: FreedSlot, now: Date): Promise<void> {
  const key = freedSlotKey(slot.barberId, slot.startsAt, slot.eventId);
  await enqueue(db, {
    type: FREED_SLOT_JOB,
    runAt: now,
    payload: {
      barberId: slot.barberId,
      startsAt: slot.startsAt.toISOString(),
      key,
      wave: 1,
      excludeClientId: slot.excludeClientId ?? null,
    },
    dedupeKey: `liberee:${key}:1`,
  });
}

/** Au plus ce nombre de créneaux sont proposés quand un blocage est retiré. */
export const MAX_SLOTS_PER_REMOVED_BLOCK = 5;

/**
 * Un blocage (créneau bloqué, jour off, imprévu) est retiré : du temps se libère. Les 5 premiers
 * créneaux libres de la plage (pour la plus courte prestation du barber) sont proposés à la liste
 * d'attente, chacun avec ses propres offres. Ils ne se chevauchent pas : sinon on paierait des
 * messages pour une place qui disparaît dès que la voisine est prise.
 */
export async function enqueueFreedRange(
  db: Db,
  opts: { barberId: string; blockId: string; start: Date; end: Date; now: Date },
): Promise<number> {
  const barber = await loadBarber(db, opts.barberId);
  if (!barber) return 0;
  const [shortest] = await db
    .select({ minutes: sql<number | null>`min(${services.durationMinutes})::int` })
    .from(services)
    .where(and(eq(services.barberId, opts.barberId), eq(services.active, true)));
  const query = { barber, durationMinutes: shortest?.minutes ?? DEFAULT_DURATION_MINUTES, now: opts.now };
  const from = opts.start.getTime() > opts.now.getTime() ? opts.start : opts.now;
  const slots: Date[] = [];
  const length = query.durationMinutes * MIN;
  let takenUntil = 0;
  for (let date = parisDate(from), i = 0; date <= parisDate(opts.end) && i < 31 && slots.length < MAX_SLOTS_PER_REMOVED_BLOCK; date = addDays(date, 1), i++) {
    for (const slot of await findDaySlots(db, query, date)) {
      if (slot < opts.start || slot >= opts.end || slot.getTime() < takenUntil || slots.length >= MAX_SLOTS_PER_REMOVED_BLOCK) continue;
      slots.push(slot);
      takenUntil = slot.getTime() + length;
    }
  }
  for (const slot of slots) await enqueueFreedSlot(db, { barberId: opts.barberId, startsAt: slot, eventId: `blk${opts.blockId}` }, opts.now);
  return slots.length;
}

// ---------------------------------------------------------------------------
// Expiration
// ---------------------------------------------------------------------------

/**
 * Les offres dont le délai est passé deviennent « expiree » ; leur inscription redevient « active »
 * (le client reste sur la liste), ou « expiree » si sa plage est finie. `offerId` : une seule offre.
 */
export async function expireDueOffers(db: Db, now: Date, offerId?: string): Promise<number> {
  const rows = await db
    .update(waitlistOffers)
    .set({ status: 'expiree' })
    .where(
      and(
        eq(waitlistOffers.status, 'envoyee'),
        lte(waitlistOffers.expiresAt, now),
        offerId ? eq(waitlistOffers.id, offerId) : undefined,
      ),
    )
    .returning({ entryId: waitlistOffers.entryId });
  await reopenEntries(db, rows.map((r) => r.entryId), now);
  return rows.length;
}

/** Remet des inscriptions « proposee » en « active » (ou « expiree » si leur plage est finie). */
async function reopenEntries(db: Db, entryIds: string[], now: Date): Promise<void> {
  if (entryIds.length === 0) return;
  await db
    .update(waitlistEntries)
    .set({ status: sql`case when ${waitlistEntries.expiresAt} > ${now.toISOString()}::timestamptz then 'active'::waitlist_status else 'expiree'::waitlist_status end` })
    .where(and(inArray(waitlistEntries.id, entryIds), eq(waitlistEntries.status, 'proposee')));
}

export function offerExpireHandler(deps: { db: Db; clock: Clock }): JobHandler {
  return {
    async run(job) {
      const offerId = (job.payload as { offerId?: string }).offerId;
      if (!offerId) return 'ignore';
      await expireDueOffers(deps.db, deps.clock(), offerId);
      return 'fait';
    },
  };
}

// ---------------------------------------------------------------------------
// Offres (vagues 1 et 2)
// ---------------------------------------------------------------------------

export interface OfferDeps {
  db: Db;
  sender: Sender;
  clock: Clock;
  policy: Policy;
  log: { info(obj: object, msg: string): void; warn(obj: object, msg: string): void; error(obj: object, msg: string): void };
}

async function loadBarber(db: Db, barberId: string) {
  const [row] = await db
    .select({
      id: barbers.id,
      firstName: barbers.firstName,
      status: barbers.status,
      active: barbers.active,
      slotStepMinutes: barbers.slotStepMinutes,
      minBookingNoticeMinutes: barbers.minBookingNoticeMinutes,
      ownSend: barbers.colleagueReferralEnabled,
      ownReceive: barbers.colleagueReceiveEnabled,
      salonId: barbers.salonId,
      salon: salons.colleagueReferralEnabled,
    })
    .from(barbers)
    .innerJoin(salons, eq(salons.id, barbers.salonId))
    .where(eq(barbers.id, barberId));
  return row ?? null;
}

/**
 * Quelles inscriptions « peu importe le barber » ce barber peut-il servir ? S'il reçoit les clients
 * d'un collègue : toutes. Sinon, s'il est salarié : seulement celles prises sur le numéro du salon
 * (le client n'y a pas de barber à lui). null = aucune.
 */
function anyBarberEntries(b: Parameters<typeof receivesReferral>[0]): SQL | null {
  if (receivesReferral(b)) return isNull(waitlistEntries.barberId);
  return b.status === 'loueur' ? null : and(isNull(waitlistEntries.barberId), isNotNull(whatsappNumbers.salonId))!;
}

interface FreedPayload {
  barberId: string;
  startsAt: string;
  key: string;
  wave: 1 | 2;
  excludeClientId: string | null;
}

export function freedSlotHandler(deps: OfferDeps): JobHandler {
  return {
    async run(job) {
      const p = job.payload as unknown as FreedPayload;
      const { db, sender, policy, log } = deps;
      const now = deps.clock();
      const slotStart = new Date(p.startsAt);

      // Les offres de la vague 1 qui n'ont pas eu de réponse se ferment avant de choisir la suite.
      await expireDueOffers(db, now);

      if (slotStart.getTime() <= now.getTime()) return 'ignore';
      if (p.wave === 2 && slotStart.getTime() - now.getTime() <= policy.secondWaveMinNoticeMinutes * MIN) return 'ignore';

      const barber = await loadBarber(db, p.barberId);
      if (!barber || !barber.active) return 'ignore';

      const anyBarber = anyBarberEntries(barber);
      const candidates = await db
        .select({
          entryId: waitlistEntries.id,
          clientId: clients.id,
          waId: clients.waId,
          numberId: whatsappNumbers.id,
          phoneNumberId: whatsappNumbers.phoneNumberId,
          durationMinutes: bookingMinutes,
        })
        .from(waitlistEntries)
        .innerJoin(clients, eq(clients.id, waitlistEntries.clientId))
        .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, clients.whatsappNumberId))
        .leftJoin(services, eq(services.id, waitlistEntries.serviceId))
        .leftJoin(clientDurations, ownDuration)
        .where(
          and(
            eq(waitlistEntries.salonId, barber.salonId),
            eq(waitlistEntries.status, 'active'),
            gt(waitlistEntries.expiresAt, now),
            lte(waitlistEntries.wantedFrom, slotStart),
            gt(waitlistEntries.wantedTo, slotStart),
            eq(clients.excluded, false),
            p.excludeClientId ? ne(clients.id, p.excludeClientId) : undefined,
            anyBarber ? or(eq(waitlistEntries.barberId, barber.id), anyBarber) : eq(waitlistEntries.barberId, barber.id),
            // Jamais deux offres au même client pour le même créneau (vague 2 comprise).
            notExists(
              db
                .select({ one: sql`1` })
                .from(waitlistOffers)
                .where(and(eq(waitlistOffers.clientId, clients.id), eq(waitlistOffers.freedSlotKey, p.key))),
            ),
          ),
        )
        .orderBy(asc(waitlistEntries.createdAt))
        .limit(policy.waitlistWaveSize * 4);

      const fits = new Map<number, boolean>();
      const slotFitsFor = async (minutes: number) => {
        if (!fits.has(minutes)) {
          fits.set(minutes, await isSlotAvailable(db, { barber, durationMinutes: minutes, now }, slotStart));
        }
        return fits.get(minutes)!;
      };

      const seenClients = new Set<string>();
      let sent = 0;
      for (const c of candidates) {
        if (sent >= policy.waitlistWaveSize) break;
        if (seenClients.has(c.clientId)) continue;
        seenClients.add(c.clientId);
        if (!(await slotFitsFor(c.durationMinutes ?? DEFAULT_DURATION_MINUTES))) continue;

        const expiresAt = new Date(now.getTime() + policy.waitlistOfferMinutes * MIN);
        const [offer] = await db
          .insert(waitlistOffers)
          .values({ entryId: c.entryId, clientId: c.clientId, barberId: barber.id, freedSlotKey: p.key, slotStartsAt: slotStart, wave: p.wave, expiresAt })
          .onConflictDoNothing()
          .returning({ id: waitlistOffers.id });
        if (!offer) continue;
        await db.update(waitlistEntries).set({ status: 'proposee' }).where(eq(waitlistEntries.id, c.entryId));

        const result = await sender.smartSend({
          from: { id: c.numberId, phoneNumberId: c.phoneNumberId },
          to: { kind: 'client', clientId: c.clientId, waId: c.waId },
          purpose: 'place_liberee',
          sendKey: `offre:${offer.id}`,
          freedSlotKey: p.key,
          template: {
            def: TEMPLATES.placeLiberee,
            params: { barber: barber.firstName, jour: jourCourt(parisDate(slotStart)), heure: heure(slotStart) },
            buttonIds: [offerButtonId(offer.id)],
          },
        });

        if (result.outcome === 'envoye' || result.outcome === 'deja_envoye') {
          sent += 1;
          await enqueue(db, { type: OFFER_EXPIRE_JOB, runAt: expiresAt, payload: { offerId: offer.id }, dedupeKey: `offre_expire:${offer.id}` });
        } else {
          // Rien n'est parti (plafond, numéro de barber, refus de Meta) : le client reste sur la liste.
          await db.update(waitlistOffers).set({ status: 'non_envoyee' }).where(eq(waitlistOffers.id, offer.id));
          await reopenEntries(db, [c.entryId], now);
          if (result.outcome === 'echec') log.error({ offerId: offer.id, error: result.error }, "Offre de place libérée refusée par Meta");
          else log.info({ offerId: offer.id, outcome: result.outcome, reason: 'reason' in result ? result.reason : undefined }, "Offre de place libérée non envoyée");
          if (result.outcome === 'non_envoye' && result.reason === 'plafond_offres') break;
        }
      }

      // 2e vague : une seule fois, à la fin des 30 min, si au moins une offre de la vague 1 est partie.
      if (p.wave === 1 && sent > 0) {
        await enqueue(db, {
          type: FREED_SLOT_JOB,
          runAt: new Date(now.getTime() + policy.waitlistOfferMinutes * MIN),
          payload: { ...p, wave: 2 },
          dedupeKey: `liberee:${p.key}:2`,
        });
      }
      log.info({ wave: p.wave, offers: sent }, 'Offres de place libérée');
      return 'fait';
    },
  };
}

// ---------------------------------------------------------------------------
// Clic sur « Je la prends »
// ---------------------------------------------------------------------------

export type ClaimResult =
  | {
      kind: 'ok';
      appointmentId: string;
      startsAt: Date;
      barberId: string;
      barberName: string;
      serviceName: string;
      priceCents: number;
    }
  | { kind: 'perdu' }
  | { kind: 'expire' }
  | { kind: 'deja_prise' }
  | { kind: 'introuvable' };

/**
 * Le client clique « Je la prends ». Premier clic gagnant : on crée le RDV, et la contrainte
 * d'exclusion Postgres refuse le 2e si deux clics arrivent en même temps. Les autres offres du même
 * créneau passent en « perdue » (leurs clients restent sur la liste).
 */
export async function claimOffer(db: Db, opts: { offerId: string; clientId: string; now: Date }): Promise<ClaimResult> {
  const { now } = opts;
  const [offer] = await db
    .select({
      id: waitlistOffers.id,
      status: waitlistOffers.status,
      expiresAt: waitlistOffers.expiresAt,
      entryId: waitlistOffers.entryId,
      entryBarberId: waitlistEntries.barberId,
      numberBarberId: whatsappNumbers.barberId,
      barberId: waitlistOffers.barberId,
      slotStartsAt: waitlistOffers.slotStartsAt,
      freedSlotKey: waitlistOffers.freedSlotKey,
      serviceId: waitlistEntries.serviceId,
      serviceName: services.name,
      durationMinutes: bookingMinutes,
      priceCents: services.priceCents,
    })
    .from(waitlistOffers)
    .innerJoin(waitlistEntries, eq(waitlistEntries.id, waitlistOffers.entryId))
    .innerJoin(clients, eq(clients.id, waitlistOffers.clientId))
    .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, clients.whatsappNumberId))
    .leftJoin(services, eq(services.id, waitlistEntries.serviceId))
    .leftJoin(clientDurations, ownDuration)
    .where(and(eq(waitlistOffers.id, opts.offerId), eq(waitlistOffers.clientId, opts.clientId)));
  if (!offer) return { kind: 'introuvable' };

  if (offer.status === 'prise') return { kind: 'deja_prise' };
  if (offer.status === 'perdue') return { kind: 'perdu' };
  if (offer.status !== 'envoyee') return { kind: 'expire' };
  if (offer.expiresAt.getTime() <= now.getTime()) {
    await expireDueOffers(db, now, offer.id);
    return { kind: 'expire' };
  }
  if (!offer.serviceId || offer.durationMinutes === null || offer.priceCents === null || offer.serviceName === null) {
    return { kind: 'introuvable' };
  }

  const lose = async (): Promise<ClaimResult> => {
    await db.update(waitlistOffers).set({ status: 'perdue' }).where(and(eq(waitlistOffers.id, offer.id), eq(waitlistOffers.status, 'envoyee')));
    await reopenEntries(db, [offer.entryId], now);
    return { kind: 'perdu' };
  };

  const barber = await loadBarber(db, offer.barberId);
  if (!barber) return { kind: 'introuvable' };
  // Le délai minimum de réservation ne compte pas ici : le barber a lui-même proposé ce créneau.
  const stillFree = await isSlotAvailable(
    db,
    { barber: { id: barber.id, slotStepMinutes: barber.slotStepMinutes, minBookingNoticeMinutes: 0 }, durationMinutes: offer.durationMinutes, now },
    offer.slotStartsAt,
  );
  if (!stillFree) return lose();

  try {
    return await db.transaction(async (tx): Promise<ClaimResult> => {
      // Deux clics du MÊME client (double clic) : un seul passe.
      const claimed = await tx
        .update(waitlistOffers)
        .set({ status: 'prise' })
        .where(and(eq(waitlistOffers.id, offer.id), eq(waitlistOffers.status, 'envoyee')))
        .returning({ id: waitlistOffers.id });
      if (claimed.length === 0) return { kind: 'deja_prise' };

      // La contrainte d'exclusion refuse ce RDV si une autre personne a pris le créneau entre-temps.
      const created = await createAppointment(tx, {
        barberId: barber.id,
        clientId: opts.clientId,
        serviceId: offer.serviceId!,
        startsAt: offer.slotStartsAt,
        durationMinutes: offer.durationMinutes!,
        priceCents: offer.priceCents!,
        source: 'liste_attente',
        // « Peu importe » et un autre barber que le sien : il a été envoyé par le sien.
        referredFromBarberId:
          offer.entryBarberId === null && offer.numberBarberId !== barber.id ? offer.numberBarberId : null,
      });
      if (!created.ok) throw new SlotTaken();

      await tx.update(waitlistEntries).set({ status: 'servie' }).where(eq(waitlistEntries.id, offer.entryId));
      // Les autres offres du créneau sont perdues ; leurs clients restent sur la liste.
      const others = await tx
        .update(waitlistOffers)
        .set({ status: 'perdue' })
        .where(and(eq(waitlistOffers.freedSlotKey, offer.freedSlotKey), eq(waitlistOffers.status, 'envoyee'), ne(waitlistOffers.id, offer.id)))
        .returning({ entryId: waitlistOffers.entryId });
      await reopenEntries(tx, others.map((o) => o.entryId), now);
      // Le coût de l'offre gagnante compte dans le coût de ce RDV.
      await tx.update(outboundMessages).set({ appointmentId: created.appointmentId }).where(eq(outboundMessages.sendKey, `offre:${offer.id}`));
      return {
        kind: 'ok',
        appointmentId: created.appointmentId,
        startsAt: offer.slotStartsAt,
        barberId: barber.id,
        barberName: barber.firstName,
        serviceName: offer.serviceName!,
        priceCents: offer.priceCents!,
      };
    });
  } catch (err) {
    if (err instanceof SlotTaken || isOverlapError(err)) return lose();
    throw err;
  }
}

class SlotTaken extends Error {}
