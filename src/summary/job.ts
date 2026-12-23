/**
 * Bilan du dimanche (CLAUDE.md §4.9), sur la file de tâches.
 *
 * - `bilan_passage` tourne toutes les 10 min : pour chaque salon dont l'heure d'envoi est passée,
 *   il planifie UNE tâche `bilan_envoi` (clé « bilan:<salon>:<dimanche> »).
 * - `bilan_envoi` calcule les messages du salon et les envoie. Si un envoi est refusé, la tâche est
 *   rejouée ; la clé d'envoi de chaque message empêche de renvoyer ceux qui sont déjà partis.
 *
 * Qui reçoit quoi :
 * - chaque barber actif qui a un numéro perso : ses chiffres ;
 * - le gérant : le total de ses salariés et apprentis. S'il coupe aussi (même numéro perso qu'un
 *   barber), ce total remplace son bilan de barber, avec une ligne « Toi » ;
 * - le gérant, à part : l'occupation des fauteuils des loueurs. Aucun autre chiffre d'un loueur
 *   n'est lu pour lui (§5).
 */
import { and, asc, eq, inArray, like, lt } from 'drizzle-orm';
import { occupancyBetween } from '../agenda/day.js';
import { parisDate } from '../agenda/time.js';
import type { Clock } from '../clock.js';
import type { Db } from '../db/client.js';
import { barbers, jobs, salons } from '../db/schema.js';
import { enqueue } from '../jobs/queue.js';
import type { JobHandler, WorkerLog } from '../jobs/worker.js';
import { bilan } from '../messages/fr.js';
import type { Policy } from '../reminders/rules.js';
import { barberSendingNumber, managerSendingNumber } from '../whatsapp/contacts.js';
import type { Recipient, Sender } from '../whatsapp/sender.js';
import { TEMPLATES, type TemplateMessage } from '../whatsapp/templates.js';
import { isEmpty, loadFigures, type Figures } from './figures.js';
import { dueSunday, periodEndingOn, type Period } from './period.js';

export const SUMMARY_TICK_JOB = 'bilan_passage';
export const SUMMARY_JOB = 'bilan_envoi';
const TICK_MS = 10 * 60_000;

export interface SummaryMessage {
  /** Fin de la clé d'envoi : un message de ce genre par personne et par semaine. */
  key: string;
  to: Recipient;
  from: { id: string; phoneNumberId: string };
  template: TemplateMessage;
}

function figureParams(periode: string, f: Figures): Record<string, string> {
  return {
    periode,
    rdv: String(f.rdv),
    annulations: String(f.annulations),
    places: bilan.places(f.places, f.placesCents),
    collegue: String(f.collegue),
    retards: String(f.retards),
    lapins: String(f.lapins),
  };
}

/** Les messages de bilan d'un salon pour cette période. Ne renvoie rien pour une semaine sans activité. */
export async function buildSummaryMessages(
  db: Db,
  opts: { salonId: string; period: Period; lateCancelHours: number },
): Promise<SummaryMessage[]> {
  const [salon] = await db
    .select({ id: salons.id, managerPhone: salons.managerPhone, managerBarberId: salons.managerBarberId })
    .from(salons)
    .where(eq(salons.id, opts.salonId));
  if (!salon) return [];
  const everyone = await db
    .select({ id: barbers.id, salonId: barbers.salonId, firstName: barbers.firstName, status: barbers.status, active: barbers.active, phone: barbers.personalPhone })
    .from(barbers)
    .where(eq(barbers.salonId, salon.id))
    .orderBy(asc(barbers.firstName));

  const { period, lateCancelHours } = opts;
  const periode = bilan.periode(parisDate(period.from), parisDate(new Date(period.to.getTime() - 1)));
  const figuresOf = (barberIds: string[]) => loadFigures(db, { barberIds, period, lateCancelHours });
  const out: SummaryMessage[] = [];

  const team = everyone.filter((b) => b.status !== 'loueur');
  const manager = salon.managerPhone;
  // Sa fiche reliée s'il coupe ; salon pas encore relié : la fiche active qui a son numéro.
  const managerBarber = manager
    ? (everyone.find((b) => b.active && (salon.managerBarberId ? b.id === salon.managerBarberId : b.phone === manager)) ?? null)
    : null;
  const teamTotal = manager && team.length > 0 ? await figuresOf(team.map((b) => b.id)) : null;

  // Le gérant reçoit le total de l'équipe. Seul cas sans total : il est lui-même toute l'équipe.
  const managerIsWholeTeam = team.length === 1 && team[0]!.id === managerBarber?.id;
  const sendTeamTotal = teamTotal !== null && !isEmpty(teamTotal) && !managerIsWholeTeam;

  for (const b of everyone) {
    if (!b.active || !b.phone) continue;
    if (sendTeamTotal && b.id === managerBarber?.id) continue; // un seul message : le total + « Toi »
    const own = await figuresOf([b.id]);
    if (isEmpty(own)) continue;
    const from = await barberSendingNumber(db, b);
    if (!from) continue;
    out.push({
      key: `barber:${b.id}`,
      to: { kind: 'barber', barberId: b.id, waId: b.phone },
      from,
      template: { def: TEMPLATES.bilanSemaine, params: figureParams(periode, own), buttonIds: [] },
    });
  }

  if (!manager) return out;
  const from = await managerSendingNumber(db, salon.id);
  if (!from) return out;
  // Un gérant qui coupe est un barber pour WhatsApp : sa fenêtre de 24 h est celle du barber.
  const to: Recipient = managerBarber
    ? { kind: 'barber', barberId: managerBarber.id, waId: manager }
    : { kind: 'gerant', salonId: salon.id, waId: manager };
  const managerFrom = managerBarber ? ((await barberSendingNumber(db, managerBarber)) ?? from) : from;

  if (sendTeamTotal) {
    const own = managerBarber ? await figuresOf([managerBarber.id]) : null;
    out.push({
      key: `equipe:${salon.id}`,
      to,
      from: managerFrom,
      template: own
        ? { def: TEMPLATES.bilanGerant, params: { ...figureParams(periode, teamTotal), toi: bilan.toi(own.rdv, own.lapins) }, buttonIds: [] }
        : { def: TEMPLATES.bilanSemaine, params: figureParams(periode, teamTotal), buttonIds: [] },
    });
  }

  // Loueurs : uniquement l'occupation (le gérant lui-même, s'il est loueur, a déjà ses chiffres).
  const chairs: { prenom: string; pourcent: number }[] = [];
  let booked = 0;
  for (const b of everyone) {
    if (b.status !== 'loueur' || !b.active || b.id === managerBarber?.id) continue;
    const o = await occupancyBetween(db, { barberId: b.id, ...period });
    if (o.percent === null) continue;
    booked += o.bookedMinutes;
    chairs.push({ prenom: b.firstName, pourcent: o.percent });
  }
  if (chairs.length > 0 && booked > 0) {
    out.push({
      key: `fauteuils:${salon.id}`,
      to,
      from: managerFrom,
      template: { def: TEMPLATES.bilanFauteuils, params: { periode, fauteuils: bilan.fauteuils(chairs) }, buttonIds: [] },
    });
  }
  return out;
}

export interface SummaryDeps {
  db: Db;
  sender: Sender;
  clock: Clock;
  policy: Policy;
  log: WorkerLog;
}

/** Planifie le prochain passage (aux 10 min pile). Sans effet s'il est déjà planifié. */
export async function planSummaryTick(db: Db, now: Date): Promise<void> {
  const slot = Math.floor(now.getTime() / TICK_MS) + 1;
  await enqueue(db, { type: SUMMARY_TICK_JOB, runAt: new Date(slot * TICK_MS), dedupeKey: `${SUMMARY_TICK_JOB}:${slot}`, maxAttempts: 1 });
}

/** Planifie le bilan de chaque salon dont c'est l'heure. Sans effet s'il est déjà planifié ou parti. */
export async function planDueSummaries(db: Db, now: Date): Promise<number> {
  const rows = await db.select({ id: salons.id, summaryTime: salons.summaryTime }).from(salons);
  let planned = 0;
  for (const s of rows) {
    const sunday = dueSunday(now, s.summaryTime);
    if (!sunday) continue;
    const job = await enqueue(db, { type: SUMMARY_JOB, runAt: now, payload: { salonId: s.id, sunday }, dedupeKey: `bilan:${s.id}:${sunday}` });
    if (job) planned += 1;
  }
  return planned;
}

interface SummaryPayload {
  salonId?: string;
  sunday?: string;
  /** `npm run simulate -- bilan` : la semaine est arrêtée à cet instant, avec des clés d'envoi à part. */
  preview?: string;
}

export function summaryHandlers(deps: SummaryDeps): Record<string, JobHandler> {
  const { db, log } = deps;
  return {
    [SUMMARY_TICK_JOB]: {
      async run() {
        const now = deps.clock();
        // Le passage suivant d'abord : une erreur plus bas ne casse pas la chaîne.
        await planSummaryTick(db, now);
        await db
          .delete(jobs)
          .where(and(eq(jobs.type, SUMMARY_TICK_JOB), like(jobs.dedupeKey, `${SUMMARY_TICK_JOB}:%`), inArray(jobs.status, ['fait', 'echec']), lt(jobs.runAt, new Date(now.getTime() - 24 * 60 * 60_000))));
        await planDueSummaries(db, now);
        return 'fait';
      },
    },
    [SUMMARY_JOB]: {
      async run(job) {
        const p = job.payload as SummaryPayload;
        if (!p.salonId || !p.sunday) return 'ignore';
        let period = periodEndingOn(p.sunday);
        let prefix = `bilan:${p.sunday}`;
        if (p.preview) {
          period = { from: period.from, to: new Date(p.preview) };
          prefix = `bilan_essai:${p.preview}`;
        }
        const messages = await buildSummaryMessages(db, { salonId: p.salonId, period, lateCancelHours: deps.policy.lateCancelHours });
        const failures: string[] = [];
        for (const m of messages) {
          const result = await deps.sender.smartSend({
            from: m.from,
            to: m.to,
            purpose: 'barber',
            sendKey: `${prefix}:${m.key}`,
            template: m.template,
          });
          if (result.outcome === 'echec') failures.push(result.error);
        }
        log.info({ salonId: p.salonId, messages: messages.length, failures: failures.length }, 'Bilan du dimanche');
        if (failures.length > 0) throw new Error(`Bilan refusé par Meta (${failures.length}) : ${failures[0]}`);
        return 'fait';
      },
    },
  };
}
