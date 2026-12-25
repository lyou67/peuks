/**
 * Les formulaires envoyés (table flow_sessions). Le jeton est un secret tiré au hasard : la base n'en
 * garde que l'empreinte. Il vaut pour UN client sur UN numéro, expire, et ne sert qu'à une action.
 */
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { barbers, clients, flowSessions, outboundMessages, salons, whatsappNumbers, type FlowFallback, type FlowResult } from '../db/schema.js';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** Moins que la fenêtre de 24 h ouverte par le message du client : « C'est calé » part toujours en message libre. */
export const FORM_TTL_MS = 23 * HOUR;
/** Il a écrit BOUTONS, ou son téléphone refuse le formulaire : que des boutons pendant ce temps. */
export const BUTTONS_FOR_MS = DAY;
/** Meta refuse le formulaire : on n'essaie plus sur ce numéro pendant ce temps. */
export const REFUSED_PAUSE_MS = 30 * 60_000;
export const REFUSED_CLIENTS = 3;
/** Refus qui touchent tout le numéro : formulaire bloqué, limité, ou compte bloqué (doc Meta). */
const REFUSED_FOR_ALL = new Set(['132068', '132069', '139000']);

export type FormScreen = 'ACCUEIL' | 'RESERVER' | 'HORAIRE' | 'ANNULER' | 'RETARD';

export interface FormState {
  /** L'écran d'ouverture. */
  open: FormScreen;
  /** Le RDV à déplacer, à annuler, ou en retard. */
  appointmentId: string | null;
  intent: 'reserver' | 'modifier' | 'annuler' | 'retard';
  barberId: string | null;
  /** « Peu importe ». */
  any: boolean;
  /** Le barber complet qui l'envoie chez un collègue. */
  originId: string | null;
  serviceId: string | null;
  supplementIds: string[];
  day: string;
  /** Instant ISO. */
  hour: string;
  /** « Peu importe » : qui prend cette heure. */
  pick: { barberId: string; serviceId: string } | null;
  waitDay: string;
  allDays: boolean;
  allHours: boolean;
  /** Il n'a pas vu l'écran « Avec qui ? » : on rappelle le nom du barber. */
  skipped: boolean;
}

export const EMPTY_FORM: FormState = {
  open: 'ACCUEIL',
  appointmentId: null,
  intent: 'reserver',
  barberId: null,
  any: false,
  originId: null,
  serviceId: null,
  supplementIds: [],
  day: '',
  hour: '',
  pick: null,
  waitDay: '',
  allDays: false,
  allHours: false,
  skipped: false,
};

/**
 * Un formulaire déjà rempli. Barber et prestation connus : il s'ouvre sur les heures. Une valeur
 * périmée (prestation retirée, jour complet…) est ignorée à l'ouverture, jamais bloquante.
 */
export function prefilledForm(p: { barberId?: string | null; serviceId?: string | null; day?: string | null }): FormState {
  const ready = !!p.barberId && !!p.serviceId;
  return {
    ...EMPTY_FORM,
    open: ready ? 'HORAIRE' : 'RESERVER',
    skipped: ready,
    barberId: p.barberId ?? null,
    serviceId: p.serviceId ?? null,
    day: p.day ?? '',
  };
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export async function createFormSession(
  db: Db,
  opts: { numberId: string; clientId: string; state: FormState; now: Date; fallback?: FlowFallback },
): Promise<{ id: string; token: string }> {
  const token = randomBytes(24).toString('base64url');
  const [row] = await db
    .insert(flowSessions)
    .values({
      tokenHash: hash(token),
      whatsappNumberId: opts.numberId,
      clientId: opts.clientId,
      state: opts.state,
      expiresAt: new Date(opts.now.getTime() + FORM_TTL_MS),
      createdAt: opts.now,
      ...(opts.fallback ? { fallbackAt: opts.now, fallbackReason: opts.fallback } : {}),
    })
    .returning({ id: flowSessions.id });
  return { id: row!.id, token };
}

/** Le formulaire de ce jeton, avec son client, son numéro et son salon. */
export async function findFormSession(db: Db, token: string) {
  const [row] = await db
    .select({
      session: flowSessions,
      client: { id: clients.id, excluded: clients.excluded },
      number: { id: whatsappNumbers.id, active: whatsappNumbers.active, barberId: whatsappNumbers.barberId },
      barberActive: barbers.active,
      barberStatus: barbers.status,
      salon: { id: salons.id, name: salons.name, paymentMethods: salons.paymentMethods },
    })
    .from(flowSessions)
    .innerJoin(clients, eq(clients.id, flowSessions.clientId))
    .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, flowSessions.whatsappNumberId))
    .leftJoin(barbers, eq(barbers.id, whatsappNumbers.barberId))
    .innerJoin(salons, eq(salons.id, sql`coalesce(${whatsappNumbers.salonId}, ${barbers.salonId})`))
    // Le client doit être celui de CE numéro.
    .where(and(eq(flowSessions.tokenHash, hash(token)), eq(clients.whatsappNumberId, whatsappNumbers.id)));
  return row ?? null;
}

export async function saveFormState(db: Db, id: string, state: FormState, openedAt?: Date): Promise<void> {
  await db
    .update(flowSessions)
    .set({ state, ...(openedAt ? { openedAt: sql`coalesce(${flowSessions.openedAt}, ${openedAt.toISOString()}::timestamptz)` } : {}) })
    .where(and(eq(flowSessions.id, id), isNull(flowSessions.finishedAt)));
}

/** Prend le formulaire : une seule action par jeton, même si deux appuis arrivent ensemble. */
export async function claimForm(db: Db, id: string, result: FlowResult, now: Date): Promise<boolean> {
  const rows = await db
    .update(flowSessions)
    .set({ finishedAt: now, result })
    .where(and(eq(flowSessions.id, id), isNull(flowSessions.finishedAt)))
    .returning({ id: flowSessions.id });
  return rows.length === 1;
}

/** Il préfère les boutons : pendant 24 h, plus de formulaire pour lui. */
export async function switchToButtons(db: Db, opts: { clientId: string; reason: FlowFallback; now: Date }): Promise<void> {
  await db.update(clients).set({ buttonsUntil: new Date(opts.now.getTime() + BUTTONS_FOR_MS) }).where(eq(clients.id, opts.clientId));
  await db
    .update(flowSessions)
    .set({ fallbackAt: opts.now, fallbackReason: opts.reason })
    .where(
      and(
        eq(flowSessions.clientId, opts.clientId),
        isNull(flowSessions.finishedAt),
        isNull(flowSessions.fallbackAt),
        gt(flowSessions.expiresAt, opts.now),
      ),
    );
}

/** Refus de Meta depuis `since`, par numéro : assez graves pour arrêter les formulaires ? */
export async function refusedNumbers(db: Db, opts: { since: Date; numberId?: string }): Promise<{ numberId: string; codes: string[] }[]> {
  const rows = await db
    .select({ numberId: flowSessions.whatsappNumberId, clientId: flowSessions.clientId, code: outboundMessages.errorCode })
    .from(flowSessions)
    .innerJoin(outboundMessages, eq(outboundMessages.id, flowSessions.outboundMessageId))
    .where(
      and(
        eq(flowSessions.fallbackReason, 'refus'),
        gt(flowSessions.fallbackAt, opts.since),
        opts.numberId ? eq(flowSessions.whatsappNumberId, opts.numberId) : undefined,
      ),
    );
  return [...new Set(rows.map((r) => r.numberId))].flatMap((numberId) => {
    const mine = rows.filter((r) => r.numberId === numberId);
    const serious = mine.some((r) => REFUSED_FOR_ALL.has(r.code ?? '')) || new Set(mine.map((r) => r.clientId)).size >= REFUSED_CLIENTS;
    return serious ? [{ numberId, codes: [...new Set(mine.map((r) => r.code ?? 'inconnu'))] }] : [];
  });
}

/** Conservation : comme les messages (60 jours avec le client, puis 12 mois pour les chiffres). */
export async function purgeFormSessions(db: Db, limits: { text: Date; trace: Date }): Promise<void> {
  await db.delete(flowSessions).where(lt(flowSessions.createdAt, limits.trace));
  await db
    .update(flowSessions)
    .set({ clientId: null, appointmentId: null, outboundMessageId: null, state: {} })
    .where(and(lt(flowSessions.createdAt, limits.text), isNotNull(flowSessions.clientId)));
}

export interface FormCounts {
  sent: number;
  opened: number;
  finished: number;
  abandoned: number;
  fallback: Record<FlowFallback, number>;
}

/** Les chiffres de `npm run couts`. Abandonné : expiré sans être terminé, ni repassé aux boutons. */
export async function countForms(db: Db, period: { from: Date; to: Date }, now: Date): Promise<FormCounts> {
  const s = flowSessions;
  const n = (condition: ReturnType<typeof sql>) => sql<number>`(count(*) filter (where ${condition}))::int`;
  const [row] = await db
    .select({
      // Pas envoyé : on est passé aux boutons avant (formulaire en pause) ou Meta l'a refusé.
      sent: n(sql`${s.fallbackReason} is distinct from 'refus' and ${s.fallbackReason} is distinct from 'lenteur'`),
      opened: n(sql`${s.openedAt} is not null`),
      finished: n(sql`${s.finishedAt} is not null`),
      abandoned: n(sql`${s.finishedAt} is null and ${s.fallbackAt} is null and ${s.expiresAt} <= ${now.toISOString()}::timestamptz`),
      demande: n(sql`${s.fallbackReason} = 'demande'`),
      refus: n(sql`${s.fallbackReason} = 'refus'`),
      lenteur: n(sql`${s.fallbackReason} = 'lenteur'`),
    })
    .from(s)
    .where(and(sql`${s.createdAt} >= ${period.from.toISOString()}::timestamptz`, lt(s.createdAt, period.to)));
  const { demande, refus, lenteur, ...rest } = row!;
  return { ...rest, fallback: { demande, refus, lenteur } };
}
