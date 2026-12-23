/**
 * Qui fait partie du salon : la fiche de barber du gérant (« Je coupe aussi »), les départs
 * (« Il ne travaille plus ici ») et le statut (salarié, apprenti, loueur).
 *
 * Une fiche inactive (`barbers.active = false`) n'est plus proposée aux clients et ne peut plus
 * ouvrir l'app. Son historique est gardé. C'est réversible.
 *
 * Réservé à Peuks (scripts seulement, aucune route web) : relier un gérant à une fiche qui existe
 * déjà, changer un statut, faire partir un loueur.
 */
import { and, asc, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import {
  accessLinks,
  appointments,
  barbers,
  barberWindows,
  clients,
  managerWindows,
  salons,
  services,
  waitlistEntries,
  whatsappNumbers,
} from '../db/schema.js';
import { BUSY_STATUSES } from './availability.js';
import { clientName } from './display.js';

export interface UpcomingForBarber {
  id: string;
  startsAt: Date;
  clientFirstName: string | null;
  serviceName: string | null;
}

/** Les RDV pas encore finis de ce barber. S'il en reste, on ne peut pas le sortir du planning. */
export async function upcomingForBarber(db: Db, barberId: string, now: Date): Promise<UpcomingForBarber[]> {
  return db
    .select({ id: appointments.id, startsAt: appointments.startsAt, clientFirstName: clientName, serviceName: services.name })
    .from(appointments)
    .leftJoin(clients, eq(clients.id, appointments.clientId))
    .leftJoin(services, eq(services.id, appointments.serviceId))
    .where(and(eq(appointments.barberId, barberId), inArray(appointments.status, [...BUSY_STATUSES]), gt(appointments.endsAt, now)))
    .orderBy(asc(appointments.startsAt));
}

export type LeaveResult = { ok: true } | { ok: false; upcoming: UpcomingForBarber[] };

/** Coupe les liens d'accès « barber » de cette fiche : les sessions ouvertes se ferment aussitôt. */
async function revokeBarberLinks(db: Db, barberId: string, now: Date): Promise<number> {
  const rows = await db
    .update(accessLinks)
    .set({ revokedAt: now })
    .where(and(eq(accessLinks.barberId, barberId), isNull(accessLinks.revokedAt)))
    .returning({ id: accessLinks.id });
  return rows.length;
}

/**
 * Un barber quitte le salon. Refusé tant qu'il a des RDV à venir. Les clients d'un LOUEUR sont à
 * lui : ses inscriptions en liste d'attente sont annulées, personne d'autre ne les reprend.
 */
export async function removeFromTeam(db: Db, opts: { barberId: string; now: Date }): Promise<LeaveResult> {
  return db.transaction(async (tx) => {
    const upcoming = await upcomingForBarber(tx, opts.barberId, opts.now);
    if (upcoming.length > 0) return { ok: false as const, upcoming };
    const [b] = await tx
      .update(barbers)
      .set({ active: false })
      .where(eq(barbers.id, opts.barberId))
      .returning({ status: barbers.status });
    await revokeBarberLinks(tx, opts.barberId, opts.now);
    if (b?.status === 'loueur') {
      const own = await tx
        .select({ id: clients.id })
        .from(clients)
        .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, clients.whatsappNumberId))
        .where(eq(whatsappNumbers.barberId, opts.barberId));
      await tx
        .update(waitlistEntries)
        .set({ status: 'annulee' })
        .where(
          and(
            inArray(waitlistEntries.status, ['active', 'proposee']),
            own.length > 0
              ? or(eq(waitlistEntries.barberId, opts.barberId), inArray(waitlistEntries.clientId, own.map((c) => c.id)))
              : eq(waitlistEntries.barberId, opts.barberId),
          ),
        );
    }
    return { ok: true as const };
  });
}

/** Il revient : de nouveau proposé aux clients. Son accès, lui, reste coupé (nouveau lien à envoyer). */
export async function bringBack(db: Db, barberId: string): Promise<void> {
  await db.update(barbers).set({ active: true }).where(eq(barbers.id, barberId));
}

// ---------------------------------------------------------------------------
// « Je coupe aussi » (le gérant, depuis son écran)
// ---------------------------------------------------------------------------

export type CutsResult = LeaveResult | { ok: false; error: string };

/**
 * Le gérant coupe (ou ne coupe plus). Cette fonction n'accepte AUCUN identifiant de barber : elle
 * ne touche que la fiche déjà reliée au salon, ou en crée une neuve avec `firstName`.
 */
export async function setManagerCuts(
  db: Db,
  opts: { salonId: string; cuts: boolean; firstName?: string | null; now: Date },
): Promise<CutsResult> {
  return db.transaction(async (tx) => {
    const [salon] = await tx
      .select({ managerBarberId: salons.managerBarberId, managerPhone: salons.managerPhone })
      .from(salons)
      .where(eq(salons.id, opts.salonId))
      .for('update');
    if (!salon) return { ok: false as const, error: 'Salon introuvable.' };
    const linked = salon.managerBarberId
      ? (await tx.select().from(barbers).where(eq(barbers.id, salon.managerBarberId)))[0]
      : undefined;
    if (linked && (linked.salonId !== opts.salonId || linked.status === 'loueur')) {
      return { ok: false as const, error: 'Ta fiche de barber pose un problème : contacte Peuks.' };
    }

    if (!opts.cuts) {
      if (!linked || !linked.active) return { ok: true as const };
      const upcoming = await upcomingForBarber(tx, linked.id, opts.now);
      if (upcoming.length > 0) return { ok: false as const, upcoming };
      await tx.update(barbers).set({ active: false }).where(eq(barbers.id, linked.id));
      return { ok: true as const };
    }

    if (linked) {
      await bringBack(tx, linked.id);
      return { ok: true as const };
    }
    const firstName = (opts.firstName ?? '').trim().replace(/\s+/g, ' ');
    if (!firstName || [...firstName].length > 20) return { ok: false as const, error: 'Indique ton prénom (20 caractères max).' };
    const [created] = await tx
      .insert(barbers)
      .values({ salonId: opts.salonId, firstName, status: 'salarie', personalPhone: salon.managerPhone })
      .returning({ id: barbers.id });
    await tx.update(salons).set({ managerBarberId: created!.id, managerFirstName: firstName }).where(eq(salons.id, opts.salonId));
    return { ok: true as const };
  });
}

// ---------------------------------------------------------------------------
// Réservé à Peuks (scripts)
// ---------------------------------------------------------------------------

/**
 * Relie le gérant d'un salon à une fiche de barber qui existe déjà. Le barber doit être du même
 * salon et ne jamais être un loueur. Il coupe (fiche réactivée), et ses liens « barber » sont
 * coupés : une personne = un lien, celui du gérant.
 */
export async function linkManagerBarber(
  db: Db,
  opts: { salonId: string; barberId: string; now: Date },
): Promise<{ revokedLinks: number; phoneConflict: boolean }> {
  return db.transaction(async (tx) => {
    const [barber] = await tx.select().from(barbers).where(eq(barbers.id, opts.barberId));
    if (!barber || barber.salonId !== opts.salonId) throw new Error('Ce barber n’est pas dans ce salon.');
    if (barber.status === 'loueur') throw new Error('Un loueur ne peut pas être la fiche du gérant.');
    const [salon] = await tx.select().from(salons).where(eq(salons.id, opts.salonId));
    if (!salon) throw new Error('Salon introuvable.');

    await tx.update(salons).set({ managerBarberId: barber.id, managerFirstName: barber.firstName }).where(eq(salons.id, salon.id));
    await bringBack(tx, barber.id);
    const revokedLinks = await revokeBarberLinks(tx, barber.id, opts.now);

    // Un seul numéro perso pour le gérant qui coupe : on complète celui qui manque, sans écraser.
    let phoneConflict = false;
    if (salon.managerPhone && !barber.personalPhone) {
      const [taken] = await tx
        .select({ id: barbers.id })
        .from(barbers)
        .where(and(eq(barbers.salonId, salon.id), eq(barbers.personalPhone, salon.managerPhone), eq(barbers.active, true)));
      if (taken) phoneConflict = true;
      else await tx.update(barbers).set({ personalPhone: salon.managerPhone }).where(eq(barbers.id, barber.id));
    } else if (barber.personalPhone && !salon.managerPhone) {
      await tx.update(salons).set({ managerPhone: barber.personalPhone }).where(eq(salons.id, salon.id));
      await tx.delete(managerWindows).where(eq(managerWindows.salonId, salon.id));
    } else if (barber.personalPhone && salon.managerPhone !== barber.personalPhone) {
      phoneConflict = true;
    }
    return { revokedLinks, phoneConflict };
  });
}

/**
 * Change le statut d'un barber. Passer quelqu'un loueur coupe ses liens : le gérant a pu les voir,
 * et il ne doit plus pouvoir ouvrir son agenda. La fiche du gérant ne peut pas devenir un loueur.
 */
export async function setBarberStatus(
  db: Db,
  opts: { barberId: string; status: 'salarie' | 'apprenti' | 'loueur'; now: Date },
): Promise<{ previous: 'salarie' | 'apprenti' | 'loueur'; revokedLinks: number }> {
  return db.transaction(async (tx) => {
    const [barber] = await tx.select().from(barbers).where(eq(barbers.id, opts.barberId));
    if (!barber) throw new Error('Barber introuvable.');
    const [manages] = await tx.select({ id: salons.id }).from(salons).where(eq(salons.managerBarberId, barber.id));
    if (manages && opts.status === 'loueur') throw new Error('C’est la fiche du gérant : elle ne peut pas devenir loueur.');

    const becomesRenter = opts.status === 'loueur' && barber.status !== 'loueur';
    await tx
      .update(barbers)
      .set({
        status: opts.status,
        // Le report d'un loueur se règle par lui seul : il repart coupé.
        ...(becomesRenter ? { colleagueReferralEnabled: false, colleagueReceiveEnabled: false } : {}),
      })
      .where(eq(barbers.id, barber.id));
    const revokedLinks = becomesRenter ? await revokeBarberLinks(tx, barber.id, opts.now) : 0;
    return { previous: barber.status, revokedLinks };
  });
}

/** Le numéro perso d'un barber a changé : la fenêtre de 24 h de l'ancien ne vaut rien pour le nouveau. */
export async function forgetBarberWindows(db: Db, barberId: string): Promise<void> {
  await db.delete(barberWindows).where(eq(barberWindows.barberId, barberId));
}
