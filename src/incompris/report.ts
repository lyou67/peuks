/**
 * Ce que dit `npm run incompris` : par semaine, combien de messages non compris, dans quelle part des
 * conversations, et combien de ces conversations s'arrêtent sans RDV.
 *
 * - Conversation : les messages d'un client sur un numéro, espacés de moins de 24 h.
 * - « A réservé » : RDV pris, déplacé ou confirmé dans les 24 h (après le premier message non
 *   compris ; après la fin de la conversation pour les autres, à titre de comparaison).
 * - Abandon : ni réservé, ni annulé par lui. Les conversations de moins de 24 h ne comptent pas
 *   encore.
 */
import { and, asc, desc, eq, gte, inArray, isNotNull, ne } from 'drizzle-orm';
import { addDays, isoWeekday, parisDate } from '../agenda/time.js';
import type { Db } from '../db/client.js';
import { appointments, clients, inboundEvents, misunderstoodMessages } from '../db/schema.js';
import { MISUNDERSTOOD_KEEP_DAYS } from './record.js';

const DAY_MS = 24 * 60 * 60_000;

export interface Share {
  abandoned: number;
  of: number;
}

export interface WeekStats {
  /** Lundi de la semaine (heure de Paris). */
  week: string;
  conversations: number;
  messages: number;
  withMisunderstood: number;
  abandon: Share;
  abandonOthers: Share;
}

export interface MisunderstoodLine {
  at: Date;
  type: string;
  step: string;
  body: string | null;
  booked: boolean;
}

export interface Report {
  weeks: WeekStats[];
  last: MisunderstoodLine[];
}

const monday = (instant: Date) => {
  const date = parisDate(instant);
  return addDays(date, 1 - isoWeekday(date));
};

export async function misunderstoodReport(db: Db, now: Date, lines = 50): Promise<Report> {
  const since = new Date(now.getTime() - MISUNDERSTOOD_KEEP_DAYS * DAY_MS);
  const received = await db
    .select({ clientId: clients.id, waId: clients.waId, at: inboundEvents.receivedAt })
    .from(inboundEvents)
    .innerJoin(clients, eq(clients.id, inboundEvents.clientId))
    .where(and(eq(inboundEvents.kind, 'message'), gte(inboundEvents.receivedAt, since), eq(clients.excluded, false)))
    .orderBy(asc(inboundEvents.receivedAt));
  const missed = await db
    .select({
      clientId: misunderstoodMessages.clientId,
      waId: clients.waId,
      at: misunderstoodMessages.createdAt,
      type: misunderstoodMessages.type,
      step: misunderstoodMessages.step,
      body: misunderstoodMessages.body,
    })
    .from(misunderstoodMessages)
    .innerJoin(clients, eq(clients.id, misunderstoodMessages.clientId))
    .where(gte(misunderstoodMessages.createdAt, since))
    .orderBy(desc(misunderstoodMessages.createdAt));

  // Par numéro de téléphone : un RDV pris chez un collègue (autre fiche) compte aussi.
  const waIds = [...new Set(received.map((r) => r.waId))];
  const rows = waIds.length
    ? await db
        .select({
          waId: clients.waId,
          createdAt: appointments.createdAt,
          confirmedAt: appointments.confirmedAt,
          cancelledAt: appointments.cancelledAt,
          cancelledBy: appointments.cancelledBy,
        })
        .from(appointments)
        .innerJoin(clients, eq(clients.id, appointments.clientId))
        .where(and(inArray(clients.waId, waIds), isNotNull(appointments.clientId), ne(appointments.source, 'barber')))
    : [];
  const booked = new Map<string, number[]>();
  const cancelled = new Map<string, number[]>();
  const note = (map: Map<string, number[]>, key: string, at: Date | null) => {
    if (at) map.set(key, [...(map.get(key) ?? []), at.getTime()]);
  };
  for (const r of rows) {
    note(booked, r.waId, r.createdAt);
    note(booked, r.waId, r.confirmedAt);
    if (r.cancelledBy === 'client') note(cancelled, r.waId, r.cancelledAt);
  }
  // Les heures de la base et celles des messages peuvent différer de quelques secondes.
  const happened = (map: Map<string, number[]>, waId: string, from: number) =>
    (map.get(waId) ?? []).some((t) => t >= from - 60_000 && t <= from + DAY_MS);

  const conversations: { clientId: string; waId: string; start: number; end: number }[] = [];
  const open = new Map<string, (typeof conversations)[number]>();
  for (const r of received) {
    const current = open.get(r.clientId);
    if (current && r.at.getTime() - current.end < DAY_MS) current.end = r.at.getTime();
    else {
      const next = { clientId: r.clientId, waId: r.waId, start: r.at.getTime(), end: r.at.getTime() };
      conversations.push(next);
      open.set(r.clientId, next);
    }
  }

  const weeks = new Map<string, WeekStats>();
  const week = (at: number) => {
    const key = monday(new Date(at));
    let w = weeks.get(key);
    if (!w) {
      w = { week: key, conversations: 0, messages: 0, withMisunderstood: 0, abandon: { abandoned: 0, of: 0 }, abandonOthers: { abandoned: 0, of: 0 } };
      weeks.set(key, w);
    }
    return w;
  };
  for (const m of missed) week(m.at.getTime()).messages++;
  for (const c of conversations) {
    const w = week(c.start);
    w.conversations++;
    const mine = missed.filter((m) => m.clientId === c.clientId && m.at.getTime() >= c.start - 60_000 && m.at.getTime() <= c.end + 5 * 60_000);
    const from = mine.length ? Math.min(...mine.map((m) => m.at.getTime())) : c.end;
    if (mine.length) w.withMisunderstood++;
    if (now.getTime() - from < DAY_MS) continue;
    // Pour les autres, on regarde toute la conversation, pas seulement après son dernier message.
    const start = mine.length ? from : c.start;
    const done =
      happened(booked, c.waId, start) || happened(booked, c.waId, from) || happened(cancelled, c.waId, start) || happened(cancelled, c.waId, from);
    const share = mine.length ? w.abandon : w.abandonOthers;
    share.of++;
    if (!done) share.abandoned++;
  }

  return {
    weeks: [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week)),
    last: missed.slice(0, lines).map((m) => ({ at: m.at, type: m.type, step: m.step, body: m.body, booked: happened(booked, m.waId, m.at.getTime()) })),
  };
}
