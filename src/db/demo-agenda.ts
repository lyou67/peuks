/**
 * Agenda de démonstration de Karim (utilisé par `npm run db:seed-agenda` et par les tests) :
 * 3 prestations, horaires du mardi au samedi 10h-13h et 14h-19h, un jour off le jeudi qui vient,
 * et un créneau bloqué le mercredi qui vient de 15h à 16h. Relançable sans doublon.
 * En option : une fiche de salon de démo (« ℹ️ Infos du salon ») et le lien d'avis Google.
 */
import { and, eq } from 'drizzle-orm';
import { addDays, isoWeekday, parisDateTime } from '../agenda/time.js';
import type { Db } from './client.js';
import { salons, services, timeBlocks, workingHours } from './schema.js';

export const DEMO_SERVICES = [
  { name: 'Coupe', durationMinutes: 30, priceCents: 2000, sortOrder: 1 },
  { name: 'Coupe + barbe', durationMinutes: 45, priceCents: 2500, sortOrder: 2 },
  { name: 'Barbe', durationMinutes: 20, priceCents: 1200, sortOrder: 3 },
] as const;

/** Mardi (2) → samedi (6). */
export const DEMO_WORKDAYS = [2, 3, 4, 5, 6] as const;
export const DEMO_RANGES = [
  ['10:00', '13:00'],
  ['14:00', '19:00'],
] as const;

/** Fiche du salon de démo (tous les champs sauf l'adresse et le lien d'avis, passés à part). */
export const DEMO_SALON_PROFILE = {
  accessInfo: 'Métro Parmentier (ligne 3)',
  paymentMethods: 'CB, espèces',
  displayedPrices: 'Coupe 20 € · Coupe + barbe 25 € · Barbe 12 € · Enfant 15 €',
  childMinAge: 4,
  latePolicy: 'au-delà de 10 min, le RDV peut être décalé.',
} as const;

/** Raison des blocages de démo : seuls ceux-là sont effacés quand on relance le seed. */
export const DEMO_BLOCK_REASON = 'Démo (seed)';

/** Prochaine date (strictement après `today`) qui tombe tel jour de la semaine ISO. */
export function nextWeekday(today: string, weekday: number): string {
  const diff = (weekday - isoWeekday(today) + 7) % 7 || 7;
  return addDays(today, diff);
}

export async function installDemoAgenda(
  db: Db,
  opts: {
    barberId: string;
    salonId: string;
    today: string;
    address?: string | null;
    /** Remplit la fiche du salon avec DEMO_SALON_PROFILE. */
    withProfile?: boolean;
    /** Lien d'avis Google du salon (PS de « C'est calé »). */
    reviewUrl?: string | null;
  },
): Promise<{ dayOff: string; blockedDay: string }> {
  const dayOff = nextWeekday(opts.today, 4); // jeudi
  const blockedDay = nextWeekday(opts.today, 3); // mercredi

  await db.transaction(async (tx) => {
    for (const s of DEMO_SERVICES) {
      const [existing] = await tx
        .select({ id: services.id })
        .from(services)
        .where(and(eq(services.barberId, opts.barberId), eq(services.name, s.name)));
      if (existing) {
        await tx.update(services).set({ ...s, active: true }).where(eq(services.id, existing.id));
      } else {
        await tx.insert(services).values({ ...s, barberId: opts.barberId });
      }
    }

    await tx.delete(workingHours).where(eq(workingHours.barberId, opts.barberId));
    await tx.insert(workingHours).values(
      DEMO_WORKDAYS.flatMap((weekday) =>
        DEMO_RANGES.map(([startTime, endTime]) => ({ barberId: opts.barberId, weekday, startTime, endTime })),
      ),
    );

    await tx.delete(timeBlocks).where(and(eq(timeBlocks.barberId, opts.barberId), eq(timeBlocks.reason, DEMO_BLOCK_REASON)));
    await tx.insert(timeBlocks).values([
      {
        barberId: opts.barberId,
        kind: 'jour_off',
        startsAt: parisDateTime(dayOff, 0),
        endsAt: parisDateTime(addDays(dayOff, 1), 0),
        reason: DEMO_BLOCK_REASON,
      },
      {
        barberId: opts.barberId,
        kind: 'bloque',
        startsAt: parisDateTime(blockedDay, 15 * 60),
        endsAt: parisDateTime(blockedDay, 16 * 60),
        reason: DEMO_BLOCK_REASON,
      },
    ]);

    const salon = {
      ...(opts.address !== undefined ? { address: opts.address } : {}),
      ...(opts.withProfile ? DEMO_SALON_PROFILE : {}),
      ...(opts.reviewUrl !== undefined ? { googleReviewUrl: opts.reviewUrl } : {}),
    };
    if (Object.keys(salon).length > 0) {
      await tx.update(salons).set(salon).where(eq(salons.id, opts.salonId));
    }
  });

  return { dayOff, blockedDay };
}
