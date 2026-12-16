/**
 * Les commandes de `npm run simulate` pour l'étape 4C (retards, imprévu). Elles agissent sur la
 * base ; c'est le serveur local qui envoie ensuite les messages (worker), en simulation.
 * Chaque fonction renvoie le texte à afficher dans le terminal. Testées avec la vraie app.
 */
import { and, asc, eq, gt, inArray, isNotNull, isNull } from 'drizzle-orm';
import { UPCOMING_STATUSES } from '../agenda/appointments.js';
import { loadDayDelay, pressDelay, type DelayKind } from '../agenda/delays.js';
import { addDays, parisDate, parisDateTime, timeToMinutes } from '../agenda/time.js';
import type { Db } from '../db/client.js';
import { appointments, barbers, clients, jobs, whatsappNumbers } from '../db/schema.js';
import { DELAY_ALERT_JOB } from '../agenda/delays.js';
import { CHECKIN_JOB, checkinDecision } from '../delays/checkin.js';
import { TIMEOUT_JOB } from '../delays/client-late.js';
import { applyImprevu, listAffected } from '../imprevu/imprevu.js';
import { enqueue } from '../jobs/queue.js';
import { heure } from '../messages/fr.js';
import { DEFAULT_POLICY } from '../reminders/rules.js';
import { buildSummaryMessages, SUMMARY_JOB } from '../summary/job.js';
import { currentSunday, periodEndingOn } from '../summary/period.js';
import { freeContent } from './templates.js';

/** Le barber du numéro WhatsApp Peuks visé. */
async function barberOf(db: Db, phoneNumberId: string) {
  const [row] = await db
    .select({ barber: barbers })
    .from(whatsappNumbers)
    .innerJoin(barbers, eq(barbers.id, whatsappNumbers.barberId))
    .where(eq(whatsappNumbers.phoneNumberId, phoneNumberId));
  if (!row) throw new Error(`Aucun barber sur le numéro ${phoneNumberId}.`);
  return row.barber;
}

const KINDS: Record<string, DelayKind> = { '+10': 'plus_10', '+20': 'plus_20', '-10': 'moins_10', heure: 'a_l_heure' };

/** `retard +10|+20|-10|heure` : comme un clic sur l'écran du barber. */
export async function simulateDelay(db: Db, opts: { phoneNumberId: string; arg: string; now: Date }): Promise<string> {
  const kind = KINDS[opts.arg];
  if (!kind) throw new Error('Usage : npm run simulate -- retard +10 | +20 | -10 | heure');
  const b = await barberOf(db, opts.phoneNumberId);
  await pressDelay(db, { barberId: b.id, kind, now: opts.now });
  const delay = await loadDayDelay(db, b.id, parisDate(opts.now), opts.now);
  const lines = delay.shifts.map((s) => `  ${s.shiftMinutes > 0 ? `+${s.shiftMinutes} min` : "à l'heure"} → passage à ${heure(s.newStartsAt)}${s.needsNotice ? '  (sera prévenu)' : ''}`);
  return [
    `${b.firstName} : ${delay.currentMinutes > 0 ? `${delay.currentMinutes} min de retard` : "à l'heure"}.`,
    ...lines,
    'Les clients seront prévenus après le délai de regroupement. Pour ne pas attendre : npm run simulate -- alertes',
  ].join('\n');
}

/** `alertes` : fin du délai de regroupement, les alertes de retard partent maintenant. */
export async function simulateAlertsNow(db: Db, opts: { now: Date }): Promise<string> {
  const rows = await db
    .update(jobs)
    .set({ runAt: opts.now })
    .where(and(eq(jobs.type, DELAY_ALERT_JOB), eq(jobs.status, 'a_faire')))
    .returning({ id: jobs.id });
  return rows.length > 0 ? 'Alertes de retard lancées. Regarde le terminal du serveur.' : 'Aucune alerte de retard en attente. Commence par : npm run simulate -- retard +20';
}

const WHY = {
  coupee: 'la question est coupée dans ses réglages (onglet Retards)',
  pas_de_numero: "il n'a pas de WhatsApp perso enregistré (Réglages, onglet Retards)",
  mauvais_jour: "aujourd'hui n'est pas un de ses jours (Réglages, onglet Retards)",
  hors_horaires: 'il est hors de ses horaires, en pause ou sur un créneau bloqué',
  aucun_rdv_dans_l_heure: "aucun de ses RDV ne commence dans l'heure qui vient",
  bouton_recent: 'il a touché à un bouton de retard il y a moins de 2 h',
  deja_envoyee: 'il a déjà reçu la question il y a moins de 2 h',
} as const;

/** `verif` : lance tout de suite la vérification « T'es à l'heure ? », ou dit pourquoi elle ne partirait pas. */
export async function simulateCheckin(db: Db, opts: { phoneNumberId: string; now: Date }): Promise<string> {
  const b = await barberOf(db, opts.phoneNumberId);
  const decision = await checkinDecision(db, b, opts.now, DEFAULT_POLICY);
  if (!decision.send) return `« T'es à l'heure ? » ne part pas à ${b.firstName} : ${WHY[decision.reason]}.`;
  await enqueue(db, { type: CHECKIN_JOB, runAt: opts.now, dedupeKey: `${CHECKIN_JOB}:simu:${opts.now.getTime()}`, maxAttempts: 1 });
  return `« T'es à l'heure ? » part à ${b.firstName} (${b.personalPhone}). Pour répondre : npm run simulate -- barber "+10"`;
}

/**
 * `bilan` : envoie tout de suite le bilan du salon, sur la semaine en cours arrêtée à maintenant.
 * Ses clés d'envoi sont à part : un essai ne bloque pas le vrai bilan de dimanche.
 */
export async function simulateSummary(db: Db, opts: { phoneNumberId: string; now: Date }): Promise<string> {
  const b = await barberOf(db, opts.phoneNumberId);
  const sunday = currentSunday(opts.now);
  const period = { from: periodEndingOn(sunday).from, to: opts.now };
  const messages = await buildSummaryMessages(db, { salonId: b.salonId, period, lateCancelHours: DEFAULT_POLICY.lateCancelHours });
  if (messages.length === 0) {
    return [
      'Aucun bilan à envoyer. Soit la semaine est sans activité, soit personne n\'a de numéro perso :',
      '  - barber : Réglages, onglet « Retards », champ « WhatsApp perso » ;',
      '  - gérant : écran du salon, onglet « Bilan ».',
    ].join('\n');
  }
  const preview = opts.now.toISOString();
  await enqueue(db, { type: SUMMARY_JOB, runAt: opts.now, payload: { salonId: b.salonId, sunday, preview }, dedupeKey: `bilan_essai:${b.salonId}:${preview}` });
  return [
    `${messages.length} message(s) de bilan en route. Regarde le terminal du serveur.`,
    ...messages.map((m) => {
      const content = freeContent(m.template);
      return `\n── à ${m.to.waId} (${m.template.def.name})\n${content.body}`;
    }),
  ].join('\n');
}

/** Numéro perso du barber : `barber <choix>` clique en son nom sur le dernier message qu'il a reçu. */
export async function barberPersonalPhone(db: Db, opts: { phoneNumberId: string }): Promise<string> {
  const b = await barberOf(db, opts.phoneNumberId);
  if (!b.personalPhone) throw new Error(`${b.firstName} n'a pas de WhatsApp perso enregistré (Réglages, onglet Retards).`);
  return b.personalPhone;
}

/** `delai` : les 5 minutes du barber sont écoulées pour tous les retards de clients en attente. */
export async function simulateLateTimeout(db: Db, opts: { now: Date }): Promise<string> {
  const waiting = await db
    .update(appointments)
    .set({ clientLateReportedAt: new Date(opts.now.getTime() - DEFAULT_POLICY.clientLateTimeoutMinutes * 60_000) })
    .where(and(isNotNull(appointments.clientLateReportedAt), isNull(appointments.clientLateDecision), inArray(appointments.status, [...UPCOMING_STATUSES])))
    .returning({ id: appointments.id });
  if (waiting.length === 0) return "Aucun client en retard n'attend de réponse.";
  await db
    .update(jobs)
    .set({ runAt: opts.now })
    .where(and(eq(jobs.type, TIMEOUT_JOB), eq(jobs.status, 'a_faire'), inArray(jobs.appointmentId, waiting.map((r) => r.id))));
  return 'Les 5 minutes sont passées sans réponse du barber : la place est gardée. Regarde le terminal du serveur.';
}

/** `imprevu journee` ou `imprevu 14:00 19:00` : aujourd'hui, comme depuis l'écran (confirmation comprise). */
export async function simulateImprevu(db: Db, opts: { phoneNumberId: string; args: string[]; now: Date }): Promise<string> {
  const b = await barberOf(db, opts.phoneNumberId);
  const day = parisDate(opts.now);
  const [from, to] = opts.args;
  let start: Date;
  let end: Date;
  if (from === 'journee') {
    start = parisDateTime(day, 0);
    end = parisDateTime(addDays(day, 1), 0);
  } else if (from && to && /^\d{2}:\d{2}$/.test(from) && /^\d{2}:\d{2}$/.test(to)) {
    start = parisDateTime(day, timeToMinutes(from));
    end = parisDateTime(day, timeToMinutes(to));
  } else {
    throw new Error('Usage : npm run simulate -- imprevu journee   |   imprevu 14:00 19:00');
  }
  const affected = await listAffected(db, { barberId: b.id, start, end, now: opts.now });
  const res = await applyImprevu(db, { barberId: b.id, start, end, now: opts.now });
  if (!res.ok) throw new Error('La fin doit être après le début.');
  if (res.cancelled === 0) return `Imprévu posé chez ${b.firstName} : aucun RDV à venir sur la plage.`;
  return [
    `Imprévu posé chez ${b.firstName} : ${res.cancelled} RDV annulé(s).`,
    ...affected.map((a) => `  ${heure(a.startsAt)} ${a.clientFirstName ?? 'Client'}`),
    'Le message part au client. Regarde le terminal du serveur, puis : npm run simulate -- choix "Autre jour"',
  ].join('\n');
}

/** `page` : le lien de la page publique « est-ce que mon barber a du retard ? » du prochain RDV de ce client. */
export async function simulatePublicPage(db: Db, opts: { waId: string; baseUrl: string; now: Date }): Promise<string> {
  const [a] = await db
    .select({ token: appointments.publicToken, startsAt: appointments.startsAt })
    .from(appointments)
    .innerJoin(clients, eq(clients.id, appointments.clientId))
    .where(and(eq(clients.waId, opts.waId), inArray(appointments.status, [...UPCOMING_STATUSES]), gt(appointments.endsAt, opts.now)))
    .orderBy(asc(appointments.startsAt))
    .limit(1);
  if (!a) return `Le client ${opts.waId} n'a aucun RDV à venir.`;
  return `Page du RDV de ${heure(a.startsAt)} :\n  ${opts.baseUrl}/r/${a.token}`;
}
