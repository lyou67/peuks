/**
 * Effacement des données d'un client (CLAUDE.md §7), à partir de son numéro : quand il écrit
 * SUPPRIMER au bot, ou avec `npm run client:supprimer`. Même résultat dans les deux cas.
 *
 * - Ses RDV à venir sont annulés, les places proposées à la liste d'attente, le barber prévenu.
 * - Effacé : sa fiche sur tous les numéros Peuks (liste d'attente, offres, parcours, messages non
 *   compris, durées propres à lui), le prénom et le numéro saisis à la main par un barber, et les
 *   durées mesurées par « Fini » sur ses RDV.
 * - Gardé, sans lien avec lui : les RDV (heure, prestation, prix) et les messages, pour les chiffres
 *   et les coûts. Les identifiants de message de Meta contiennent son numéro : il n'en reste qu'une
 *   empreinte.
 *
 * Toute nouvelle donnée personnelle (et toute purge) doit passer par ici.
 */
import { createHash } from 'node:crypto';
import { and, asc, eq, gt, inArray, or, sql } from 'drizzle-orm';
import { UPCOMING_STATUSES } from '../agenda/appointments.js';
import type { Db } from '../db/client.js';
import { appointments, barbers, clients, inboundEvents, jobs, outboundMessages, whatsappNumbers } from '../db/schema.js';
import { enqueue } from '../jobs/queue.js';
import { enqueueFreedSlot } from '../waitlist/offers.js';
import { ERASE_CONFIRM_JOB, ERASE_NOTICE_JOB } from './jobs.js';

/** « supprimer », « SUPPRIMER », « S U P P R I M E R » : le mot seul. */
export const isEraseWord = (text: string) => text.replace(/\s+/g, '').toUpperCase() === 'SUPPRIMER';

const HIDDEN = 'efface:';
/** Empreinte d'un identifiant de message Meta : on le reconnaît sans pouvoir retrouver le numéro. */
export const hidden = (wamid: string) => `${HIDDEN}${createHash('sha256').update(wamid).digest('hex')}`;

/** Le message qui confirme l'effacement part après : son identifiant est caché à son tour. */
export async function hideSentMessage(db: Db, outboundId: string | null): Promise<void> {
  if (!outboundId) return;
  const [row] = await db.select({ wamid: outboundMessages.wamid }).from(outboundMessages).where(eq(outboundMessages.id, outboundId));
  if (!row) return;
  await db
    .update(outboundMessages)
    .set({ wamid: row.wamid ? hidden(row.wamid) : null, sendKey: null })
    .where(eq(outboundMessages.id, outboundId));
}

export interface EraseReport {
  /** Fiches client (une par numéro Peuks auquel il a écrit). */
  clients: number;
  /** RDV rendus anonymes. */
  appointments: number;
  /** Parmi eux, les RDV à venir, annulés. */
  cancelled: { startsAt: Date; barberName: string }[];
  /** `npm run client:supprimer` : la confirmation part-elle toute seule ? */
  confirmation: 'planifiee' | 'a_faire';
}

export interface EraseOptions {
  /** Le numéro au format WhatsApp (33612345678). */
  waId: string;
  now: Date;
  /** Sans `apply`, rien n'est écrit. */
  apply: boolean;
  /** Planifier la confirmation au client (ligne de commande ; le bot répond lui-même). */
  confirmByJob?: boolean;
}

/** Marge sur la fenêtre de 24 h : le message libre part par la file de tâches. */
const WINDOW_MS = (24 * 60 - 10) * 60_000;

export async function eraseClient(db: Db, opts: EraseOptions): Promise<EraseReport> {
  return db.transaction(async (tx) => {
    const found = await tx
      .select({ id: clients.id, lastMessageAt: clients.lastMessageAt, numberId: whatsappNumbers.id, phoneNumberId: whatsappNumbers.phoneNumberId })
      .from(clients)
      .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, clients.whatsappNumberId))
      .where(eq(clients.waId, opts.waId));
    const ids = found.map((c) => c.id);
    const his = or(eq(appointments.manualPhone, opts.waId), ids.length > 0 ? inArray(appointments.clientId, ids) : undefined)!;
    const rows = await tx.select({ id: appointments.id }).from(appointments).where(his);
    const upcoming = await tx
      .select({ id: appointments.id, startsAt: appointments.startsAt, barberId: appointments.barberId, barberName: barbers.firstName })
      .from(appointments)
      .innerJoin(barbers, eq(barbers.id, appointments.barberId))
      .where(and(his, inArray(appointments.status, [...UPCOMING_STATUSES]), gt(appointments.startsAt, opts.now)))
      .orderBy(asc(appointments.startsAt));
    const open = found
      .filter((c) => c.lastMessageAt && opts.now.getTime() - c.lastMessageAt.getTime() < WINDOW_MS)
      .sort((a, b) => b.lastMessageAt!.getTime() - a.lastMessageAt!.getTime())[0];
    const report: EraseReport = {
      clients: ids.length,
      appointments: rows.length,
      cancelled: upcoming.map(({ startsAt, barberName }) => ({ startsAt, barberName })),
      confirmation: opts.confirmByJob && open ? 'planifiee' : 'a_faire',
    };
    if (!opts.apply) return report;

    if (upcoming.length > 0) {
      await tx
        .update(appointments)
        .set({ status: 'annule', cancelledAt: sql`now()`, cancelledBy: 'client', clientErasedAt: opts.now })
        .where(inArray(appointments.id, upcoming.map((a) => a.id)));
      for (const a of upcoming) {
        await enqueueFreedSlot(tx, { barberId: a.barberId, startsAt: a.startsAt, eventId: `${a.id}:e` }, opts.now);
        await enqueue(tx, { type: ERASE_NOTICE_JOB, runAt: opts.now, payload: { appointmentId: a.id }, dedupeKey: `${ERASE_NOTICE_JOB}:${a.id}` });
      }
    }
    if (rows.length > 0) {
      await tx
        .update(appointments)
        .set({
          manualFirstName: null,
          manualPhone: null,
          barberChangeAt: null,
          barberChangeFrom: null,
          finishedAt: null,
          measuredMinutes: null,
          updatedAt: sql`now()`,
        })
        .where(inArray(appointments.id, rows.map((r) => r.id)));
    }
    await hideTraces(tx, opts.waId, ids);
    if (ids.length > 0) await tx.delete(clients).where(inArray(clients.id, ids));
    if (report.confirmation === 'planifiee') {
      await enqueue(tx, {
        type: ERASE_CONFIRM_JOB,
        runAt: opts.now,
        payload: { numberId: open!.numberId, phoneNumberId: open!.phoneNumberId, waId: opts.waId, cancelled: upcoming.length > 0 },
      });
    }
    return report;
  });
}

/** Messages reçus et envoyés, tâches : plus rien qui permette de retrouver le numéro. */
async function hideTraces(tx: Db, waId: string, clientIds: string[]): Promise<void> {
  const sent = clientIds.length
    ? await tx.select({ id: outboundMessages.id, wamid: outboundMessages.wamid }).from(outboundMessages).where(inArray(outboundMessages.clientId, clientIds))
    : [];
  const sentIds = sent.map((m) => m.wamid).filter((w): w is string => !!w);
  const fields = { id: inboundEvents.id, wamid: inboundEvents.wamid, eventKey: inboundEvents.eventKey };
  const received = [
    ...(clientIds.length ? await tx.select(fields).from(inboundEvents).where(inArray(inboundEvents.clientId, clientIds)) : []),
    // Les statuts (envoyé, lu…) de nos messages ne sont pas rattachés au client.
    ...(sentIds.length ? await tx.select(fields).from(inboundEvents).where(inArray(inboundEvents.wamid, sentIds)) : []),
  ];
  for (const e of received) {
    if (e.wamid.startsWith(HIDDEN)) continue;
    const code = hidden(e.wamid);
    await tx.update(inboundEvents).set({ wamid: code, eventKey: e.eventKey.replace(e.wamid, code), error: null }).where(eq(inboundEvents.id, e.id));
  }
  for (const m of sent) {
    await tx.update(outboundMessages).set({ wamid: m.wamid ? hidden(m.wamid) : null, sendKey: null }).where(eq(outboundMessages.id, m.id));
  }

  // Un message de lui encore en attente garde son texte et son numéro dans la tâche : supprimé.
  const webhook = and(eq(jobs.type, 'webhook_event'), sql`${jobs.status} <> 'en_cours'`);
  await tx.delete(jobs).where(and(webhook, sql`${jobs.payload}->'event'->>'from' = ${waId}`));
  for (const wamid of sentIds) await tx.delete(jobs).where(and(webhook, sql`${jobs.payload}->'event'->>'wamid' = ${wamid}`));
  // Anciennes tâches (avant le 24/12/2026) : la clé contenait l'identifiant Meta en clair.
  const oldKeys = received.map((e) => `webhook:${e.eventKey}`);
  if (oldKeys.length) await tx.update(jobs).set({ dedupeKey: null }).where(inArray(jobs.dedupeKey, oldKeys));
  await tx.update(jobs).set({ lastError: null }).where(sql`strpos(${jobs.lastError}, ${waId}) > 0`);
}

/** RDV à venir annulés par un effacement : affichés au barber sur son écran. */
export async function listErasedCancellations(db: Db, barberId: string, now: Date): Promise<{ startsAt: Date }[]> {
  return db
    .select({ startsAt: appointments.startsAt })
    .from(appointments)
    .where(and(eq(appointments.barberId, barberId), sql`${appointments.clientErasedAt} is not null`, gt(appointments.startsAt, now)))
    .orderBy(asc(appointments.startsAt));
}
