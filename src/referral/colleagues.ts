/**
 * Les collègues à proposer quand un barber est complet : même prestation, report autorisé des deux
 * côtés, ni imprévu ni congé ce jour-là, et au moins un créneau libre. Au plus 2, classés par leur
 * premier créneau libre.
 */
import { findDaySlotDetails } from '../agenda/availability.js';
import type { DaySlot } from '../agenda/slots.js';
import { candidatesFor, findAbsences, type TeamBarber, type TeamService } from '../agenda/team.js';
import type { Db } from '../db/client.js';
import { canRefer } from './rules.js';

export const MAX_COLLEAGUES = 2;

export interface ColleagueOption {
  barber: TeamBarber;
  service: TeamService;
  slots: Date[];
  details: DaySlot[];
}

/** Ce collègue se réserve-t-il depuis ce numéro ? Sinon, le client doit lui écrire (lien wa.me). */
export const onSameNumber = (barber: TeamBarber, number: { id: string; barberId: string | null }): boolean =>
  !barber.number || barber.number.id === number.id || (number.barberId === null && barber.status !== 'loueur');

/** Au « Oui » : le report est-il toujours permis, et le collègue toujours là ? */
export async function referralStillOk(db: Db, origin: TeamBarber, colleague: TeamBarber, date: string): Promise<boolean> {
  return canRefer(origin, colleague) && !(await findAbsences(db, [colleague.id], date)).any.has(colleague.id);
}

export async function findColleagueOptions(
  db: Db,
  opts: { origin: TeamBarber; team: TeamBarber[]; serviceName: string; date: string; now: Date; clientId?: string | null },
): Promise<ColleagueOption[]> {
  // Un loueur garde ses clients sur son numéro : sans numéro à lui, il n'est pas proposé.
  const allowed = opts.team.filter((b) => b.id !== opts.origin.id && canRefer(opts.origin, b) && (b.status !== 'loueur' || b.number !== null));
  if (allowed.length === 0) return [];
  const absent = await findAbsences(db, allowed.map((b) => b.id), opts.date);
  const candidates = await candidatesFor(db, allowed.filter((b) => !absent.any.has(b.id)), opts.serviceName, opts.clientId);
  const options: ColleagueOption[] = [];
  for (const c of candidates) {
    const details = await findDaySlotDetails(db, { barber: c.barber, durationMinutes: c.service.durationMinutes, now: opts.now }, opts.date);
    if (details.length > 0) options.push({ ...c, slots: details.map((s) => s.start), details });
  }
  return options
    .sort((a, b) => a.slots[0]!.getTime() - b.slots[0]!.getTime() || a.barber.firstName.localeCompare(b.barber.firstName, 'fr'))
    .slice(0, MAX_COLLEAGUES);
}
