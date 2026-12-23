/**
 * Inscriptions à la liste d'attente (table waitlist_entries) : un client, un barber (ou « peu
 * importe »), une plage horaire. L'inscription expire à la fin de la plage demandée.
 */
import { and, asc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { clients, services, waitlistEntries, whatsappNumbers } from '../db/schema.js';
import { enqueue } from '../jobs/queue.js';
import type { JobHandler } from '../jobs/worker.js';

export const ENTRY_EXPIRE_JOB = 'attente_expire';
/** Statuts d'une inscription encore vivante. */
const LIVE = ['active', 'proposee'] as const;

export async function registerEntry(
  db: Db,
  opts: { clientId: string; salonId: string; barberId: string | null; serviceId: string | null; from: Date; to: Date; now: Date },
): Promise<{ id: string; created: boolean } | null> {
  if (opts.to <= opts.now) return null;
  // Même inscription déjà vivante : on ne la double pas.
  const [existing] = await db
    .select({ id: waitlistEntries.id })
    .from(waitlistEntries)
    .where(
      and(
        eq(waitlistEntries.clientId, opts.clientId),
        opts.barberId ? eq(waitlistEntries.barberId, opts.barberId) : isNull(waitlistEntries.barberId),
        eq(waitlistEntries.wantedFrom, opts.from),
        eq(waitlistEntries.wantedTo, opts.to),
        inArray(waitlistEntries.status, [...LIVE]),
      ),
    );
  if (existing) return { id: existing.id, created: false };
  const [row] = await db
    .insert(waitlistEntries)
    .values({
      clientId: opts.clientId,
      salonId: opts.salonId,
      barberId: opts.barberId,
      serviceId: opts.serviceId,
      wantedFrom: opts.from,
      wantedTo: opts.to,
      expiresAt: opts.to,
    })
    .returning({ id: waitlistEntries.id });
  if (!row) throw new Error("Inscription à la liste d'attente impossible");
  await enqueue(db, { type: ENTRY_EXPIRE_JOB, runAt: opts.to, payload: { entryId: row.id }, dedupeKey: `attente_expire:${row.id}` });
  return { id: row.id, created: true };
}

/** Fin de la plage : l'inscription expire (même si une offre est en cours, elle ne sert plus). */
export async function expireEntry(db: Db, entryId: string): Promise<void> {
  await db
    .update(waitlistEntries)
    .set({ status: 'expiree' })
    .where(and(eq(waitlistEntries.id, entryId), inArray(waitlistEntries.status, [...LIVE])));
}

export function entryExpireHandler(db: Db): JobHandler {
  return {
    async run(job) {
      const entryId = (job.payload as { entryId?: string }).entryId;
      if (!entryId) return 'ignore';
      await expireEntry(db, entryId);
      return 'fait';
    },
  };
}

/**
 * « Créneau très demandé » : une liste d'attente non vide sur la plage de ce RDV (ce barber, ou
 * « peu importe le barber » dans son salon). Évalué à l'envoi du rappel.
 */
export async function hasWaitlistOnRange(
  db: Db,
  opts: { salonId: string; barberId: string; startsAt: Date; endsAt: Date; now: Date },
): Promise<boolean> {
  const [row] = await db
    .select({ id: waitlistEntries.id })
    .from(waitlistEntries)
    .where(
      and(
        eq(waitlistEntries.salonId, opts.salonId),
        or(eq(waitlistEntries.barberId, opts.barberId), isNull(waitlistEntries.barberId)),
        inArray(waitlistEntries.status, [...LIVE]),
        gt(waitlistEntries.expiresAt, opts.now),
        lt(waitlistEntries.wantedFrom, opts.endsAt),
        gt(waitlistEntries.wantedTo, opts.startsAt),
      ),
    )
    .limit(1);
  return !!row;
}

export interface WaitlistLine {
  id: string;
  clientFirstName: string | null;
  serviceName: string | null;
  wantedFrom: Date;
  wantedTo: Date;
  anyBarber: boolean;
  status: 'active' | 'proposee';
}

/**
 * Inscriptions vivantes qui touchent la période (écran barber) : celles qui visent CE barber, et les
 * « peu importe le barber » de SES clients (ceux de son numéro, et ceux du numéro du salon s'il est
 * salarié). Jamais les clients d'un collègue : un loueur garde ses clients pour lui (CLAUDE.md §5).
 */
export async function listWaitlistForBarber(
  db: Db,
  opts: { barberId: string; from: Date; to: Date; now: Date },
): Promise<WaitlistLine[]> {
  const rows = await db
    .select({
      id: waitlistEntries.id,
      clientFirstName: clients.firstName,
      serviceName: services.name,
      wantedFrom: waitlistEntries.wantedFrom,
      wantedTo: waitlistEntries.wantedTo,
      entryBarberId: waitlistEntries.barberId,
      status: waitlistEntries.status,
    })
    .from(waitlistEntries)
    .innerJoin(clients, eq(clients.id, waitlistEntries.clientId))
    .leftJoin(services, eq(services.id, waitlistEntries.serviceId))
    .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, clients.whatsappNumberId))
    .where(
      and(
        or(
          eq(waitlistEntries.barberId, opts.barberId),
          and(
            isNull(waitlistEntries.barberId),
            or(
              eq(whatsappNumbers.barberId, opts.barberId),
              eq(whatsappNumbers.salonId, sql`(select salon_id from barbers where id = ${opts.barberId} and status <> 'loueur')`),
            ),
          ),
        ),
        inArray(waitlistEntries.status, [...LIVE]),
        gt(waitlistEntries.expiresAt, opts.now),
        lt(waitlistEntries.wantedFrom, opts.to),
        gt(waitlistEntries.wantedTo, opts.from),
      ),
    )
    .orderBy(asc(waitlistEntries.wantedFrom), asc(waitlistEntries.createdAt));
  return rows.map((r) => ({
    id: r.id,
    clientFirstName: r.clientFirstName,
    serviceName: r.serviceName,
    wantedFrom: r.wantedFrom,
    wantedTo: r.wantedTo,
    anyBarber: r.entryBarberId === null,
    status: r.status as 'active' | 'proposee',
  }));
}

