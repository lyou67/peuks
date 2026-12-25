/**
 * L'équipe d'un salon vue par le bot : qui est là, sur quel numéro, avec quelles prestations, et
 * les jours / créneaux de PLUSIEURS barbers réunis (« Avec qui ? » → « Peu importe », report vers
 * un collègue).
 */
import { and, asc, eq, gt, inArray, lt } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { appointments, barbers, salons, services, timeBlocks, whatsappNumbers, workingHours } from '../db/schema.js';
import type { ReferralSettings } from '../referral/rules.js';
import type { UpcomingAppointment } from './appointments.js';
import { BUSY_STATUSES, findBookableDays, findDaySlotsFor, findFullDays, type BarberSettings } from './availability.js';
import { loadClientMinutes } from './durations.js';
import { DAYS_SHOWN, type BookableDay } from './slots.js';
import { addDays, isoWeekday, parisDateTime, timeToMinutes } from './time.js';

export interface TeamBarber extends BarberSettings, ReferralSettings {
  firstName: string;
  profile: { paymentMethods: string | null; displayedPrices: string | null; latePolicy: string | null };
  /** Son propre numéro Peuks actif, s'il en a un. */
  number: { id: string; displayPhoneNumber: string } | null;
}

export interface TeamService {
  id: string;
  name: string;
  durationMinutes: number;
  priceCents: number;
}

/** Tous les barbers actifs du salon, par prénom. */
export async function loadTeam(db: Db, salonId: string): Promise<TeamBarber[]> {
  const rows = await db
    .select({ b: barbers, salonReferral: salons.colleagueReferralEnabled, numberId: whatsappNumbers.id, display: whatsappNumbers.displayPhoneNumber })
    .from(barbers)
    .innerJoin(salons, eq(salons.id, barbers.salonId))
    .leftJoin(whatsappNumbers, and(eq(whatsappNumbers.barberId, barbers.id), eq(whatsappNumbers.active, true)))
    .where(and(eq(barbers.salonId, salonId), eq(barbers.active, true)))
    .orderBy(asc(barbers.firstName), asc(barbers.id), asc(whatsappNumbers.createdAt));
  const team = new Map<string, TeamBarber>();
  for (const { b, salonReferral, numberId, display } of rows) {
    if (team.has(b.id)) continue;
    team.set(b.id, {
      id: b.id,
      firstName: b.firstName,
      status: b.status,
      slotStepMinutes: b.slotStepMinutes,
      minBookingNoticeMinutes: b.minBookingNoticeMinutes,
      ownSend: b.colleagueReferralEnabled,
      ownReceive: b.colleagueReceiveEnabled,
      salon: salonReferral,
      profile: {
        paymentMethods: b.paymentMethods,
        displayedPrices: b.displayedPrices,
        latePolicy: b.latePolicy,
      },
      number: numberId && display ? { id: numberId, displayPhoneNumber: display } : null,
    });
  }
  return [...team.values()];
}

/**
 * Qui coupe sur ce numéro ? `null` : numéro du salon (« Avec qui ? »). Le barber est parti : un
 * salarié laisse son numéro au salon ; un loueur emporte ses clients, le numéro ne répond plus.
 */
export function numberBarber(n: { barberId: string | null; barberActive: boolean | null; barberStatus: string | null }): string | null | 'ferme' {
  if (n.barberId === null || n.barberActive !== false) return n.barberId;
  return n.barberStatus === 'loueur' ? 'ferme' : null;
}

/** Prestations actives de ces barbers, dans l'ordre d'affichage de chacun. */
export async function loadServices(db: Db, barberIds: string[]): Promise<(TeamService & { barberId: string })[]> {
  if (barberIds.length === 0) return [];
  return db
    .select({
      id: services.id,
      barberId: services.barberId,
      name: services.name,
      durationMinutes: services.durationMinutes,
      priceCents: services.priceCents,
    })
    .from(services)
    .where(and(inArray(services.barberId, barberIds), eq(services.active, true)))
    .orderBy(asc(services.sortOrder), asc(services.name));
}

/** « La même prestation » chez deux barbers = le même nom. */
export const sameServiceName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** « Peu importe » : les prestations de tous, une ligne par nom, au prix le plus bas (`fromPrice` s'il varie). */
export function mergeServices(all: TeamService[]): (TeamService & { fromPrice?: boolean })[] {
  const out: (TeamService & { fromPrice?: boolean })[] = [];
  for (const s of all) {
    const known = out.find((o) => sameServiceName(o.name, s.name));
    if (!known) out.push({ ...s });
    else if (s.priceCents !== known.priceCents) {
      known.priceCents = Math.min(known.priceCents, s.priceCents);
      known.fromPrice = true;
    }
  }
  return out;
}

export interface Candidate {
  barber: TeamBarber;
  service: TeamService;
}

/** Ces barbers-là font-ils la prestation `name` ? */
export async function candidatesFor(db: Db, team: TeamBarber[], name: string, clientId: string | null = null): Promise<Candidate[]> {
  const all = await loadServices(db, team.map((b) => b.id));
  const out: Candidate[] = [];
  for (const barber of team) {
    const service = all.find((s) => s.barberId === barber.id && sameServiceName(s.name, name));
    if (service) out.push({ barber, service });
  }
  if (!clientId) return out;
  // La durée propre à ce client passe avant celle de la prestation.
  const own = await loadClientMinutes(db, clientId, out.map((c) => c.service.id));
  return out.map((c) => ({ ...c, service: { ...c.service, durationMinutes: own.get(c.service.id) ?? c.service.durationMinutes } }));
}

/**
 * La prestation telle que ce client va la réserver : sa durée à lui s'il en a une, et les
 * suppléments du RDV qu'il déplace. `publicMinutes` est la seule durée à lui montrer.
 */
export async function serviceForClient(
  db: Db,
  opts: { serviceId: string | null; barberIds: string[]; clientId: string; moving?: UpcomingAppointment | null },
): Promise<(TeamService & { publicMinutes: number }) | null> {
  if (!opts.serviceId || !/^[0-9a-f-]{36}$/i.test(opts.serviceId) || opts.barberIds.length === 0) return null;
  const [row] = await db
    .select({ id: services.id, name: services.name, durationMinutes: services.durationMinutes, priceCents: services.priceCents })
    .from(services)
    .where(and(eq(services.id, opts.serviceId), inArray(services.barberId, opts.barberIds), eq(services.active, true)));
  if (!row) return null;
  const own = (await loadClientMinutes(db, opts.clientId, [row.id])).get(row.id);
  const extra = opts.moving?.serviceId === row.id ? opts.moving : null;
  return {
    ...row,
    durationMinutes: (own ?? row.durationMinutes) + (extra?.supplementMinutes ?? 0),
    publicMinutes: row.durationMinutes + (extra?.supplementMinutes ?? 0),
    priceCents: row.priceCents + (extra?.supplementCents ?? 0),
  };
}

const query = (c: Candidate, now: Date) => ({ barber: c.barber, durationMinutes: c.service.durationMinutes, now });

export interface TeamSlot extends Candidate {
  start: Date;
  touching: boolean;
}

/**
 * Les créneaux d'un jour, tous candidats réunis : un seul par heure. Si plusieurs sont libres, on
 * prend celui chez qui cette heure colle à un RDV, sinon celui qui a le moins de RDV ce jour-là
 * (puis l'ordre des prénoms).
 */
export async function findTeamSlots(db: Db, candidates: Candidate[], date: string, now: Date): Promise<TeamSlot[]> {
  if (candidates.length === 0) return [];
  const load = await db
    .select({ barberId: appointments.barberId })
    .from(appointments)
    .where(
      and(
        inArray(appointments.barberId, candidates.map((c) => c.barber.id)),
        inArray(appointments.status, [...BUSY_STATUSES]),
        lt(appointments.startsAt, parisDateTime(addDays(date, 1), 0)),
        gt(appointments.endsAt, parisDateTime(date, 0)),
      ),
    );
  const count = (id: string) => load.filter((a) => a.barberId === id).length;
  const ordered = [...candidates].sort((a, b) => count(a.barber.id) - count(b.barber.id));
  const byStart = new Map<number, TeamSlot>();
  const lists = await findDaySlotsFor(db, ordered.map((c) => query(c, now)), date);
  for (const [i, c] of ordered.entries()) {
    for (const slot of lists[i]!) {
      const taken = byStart.get(slot.start.getTime());
      if (!taken || (slot.touching && !taken.touching)) byStart.set(slot.start.getTime(), { ...c, ...slot });
    }
  }
  return [...byStart.values()].sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** Les prochains jours où au moins un candidat a de la place, avec l'union de leurs heures. */
export async function findTeamDays(db: Db, candidates: Candidate[], now: Date): Promise<BookableDay[]> {
  const byDate = new Map<string, Set<number>>();
  for (const c of candidates) {
    for (const d of await findBookableDays(db, query(c, now))) {
      const slots = byDate.get(d.date) ?? new Set<number>();
      for (const s of d.slots) slots.add(s.getTime());
      byDate.set(d.date, slots);
    }
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, DAYS_SHOWN)
    .map(([date, slots]) => ({ date, slots: [...slots].sort((a, b) => a - b).map((t) => new Date(t)) }));
}

/** Jours où quelqu'un est complet et où personne n'a de place : là, la liste d'attente a un sens. */
export async function findTeamFullDays(db: Db, candidates: Candidate[], now: Date): Promise<string[]> {
  const full = new Set<string>();
  for (const c of candidates) for (const d of await findFullDays(db, query(c, now))) full.add(d);
  const out: string[] = [];
  for (const date of [...full].sort()) {
    if ((await findTeamSlots(db, candidates, date, now)).length === 0) out.push(date);
  }
  return out;
}

/**
 * Congé ou imprévu ce jour-là. `any` : au moins un bout de la journée (pas de report vers lui) ;
 * `allDay` : toutes ses heures de travail sont couvertes (« absent aujourd'hui »).
 */
export async function findAbsences(db: Db, barberIds: string[], date: string): Promise<{ any: Set<string>; allDay: Set<string> }> {
  const any = new Set<string>();
  const allDay = new Set<string>();
  if (barberIds.length === 0) return { any, allDay };
  const from = parisDateTime(date, 0);
  const to = parisDateTime(addDays(date, 1), 0);
  const blocks = await db
    .select({ barberId: timeBlocks.barberId, start: timeBlocks.startsAt, end: timeBlocks.endsAt })
    .from(timeBlocks)
    .where(
      and(
        inArray(timeBlocks.barberId, barberIds),
        inArray(timeBlocks.kind, ['jour_off', 'imprevu']),
        lt(timeBlocks.startsAt, to),
        gt(timeBlocks.endsAt, from),
      ),
    )
    .orderBy(asc(timeBlocks.startsAt));
  if (blocks.length === 0) return { any, allDay };
  const hours = await db
    .select({ barberId: workingHours.barberId, start: workingHours.startTime, end: workingHours.endTime })
    .from(workingHours)
    .where(and(inArray(workingHours.barberId, barberIds), eq(workingHours.weekday, isoWeekday(date))));

  for (const id of barberIds) {
    const mine = blocks.filter((b) => b.barberId === id);
    if (mine.length === 0) continue;
    any.add(id);
    const ranges = hours.filter((h) => h.barberId === id);
    // Les blocages (triés par début) couvrent-ils chaque plage de travail de bout en bout ?
    const covered = ranges.every((r) => {
      let reached = parisDateTime(date, timeToMinutes(r.start)).getTime();
      for (const b of mine) if (b.start.getTime() <= reached) reached = Math.max(reached, b.end.getTime());
      return reached >= parisDateTime(date, timeToMinutes(r.end)).getTime();
    });
    if (ranges.length > 0 && covered) allDay.add(id);
  }
  return { any, allDay };
}
