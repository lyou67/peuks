/**
 * Coût Meta des messages envoyés (CLAUDE.md §6 : objectif < 0,04 € par RDV).
 *
 * Source de vérité : l'objet `pricing` des webhooks de statut de Meta (doc vérifiée le 15/12/2026).
 * - `pricing.type = regular` → facturé, au tarif de `pricing.category` ;
 * - `pricing.type = free_…` (free_customer_service, free_entry_point…) → gratuit ;
 *   `pricing.subtype = free_tier` : pris dans les 1 000 messages de service gratuits du mois ;
 * - pas encore de `pricing` (statut pas reçu) → « inconnu » ; simulation → « simulé » ;
 *   échec → pas facturé (Meta ne facture que les messages délivrés).
 * Les tarifs viennent de la configuration (META_PRICE_*_EUR), jamais du code.
 */
import { and, eq, gte, lt, sql } from 'drizzle-orm';
import { parisDateTime } from '../agenda/time.js';
import type { MetaPrices } from '../config.js';
import type { Db } from '../db/client.js';
import { appointments, barbers, outboundMessages, salons, whatsappNumbers } from '../db/schema.js';
import type { Period } from '../summary/period.js';

export type Billing = 'payant' | 'gratuit' | 'inconnu' | 'simule' | 'echec';

export interface CostRow {
  status: string;
  type: string;
  billable: boolean | null;
  pricingType: string | null;
  pricingCategory: string | null;
}

/** Ce message est-il facturé par Meta ? */
export function billingOf(row: CostRow): Billing {
  if (row.status === 'simule') return 'simule';
  if (row.status === 'failed') return 'echec';
  if (row.pricingType) {
    if (row.pricingType === 'regular') return 'payant';
    if (row.pricingType.startsWith('free_')) return 'gratuit';
    return 'inconnu';
  }
  // Anciens webhooks sans `type` : on se rabat sur `billable` (obsolète mais encore envoyé).
  if (row.billable !== null) return row.billable ? 'payant' : 'gratuit';
  return 'inconnu';
}

/**
 * Coût d'un message en micro-euros. 0 s'il n'est pas facturé ; null si facturé mais que le tarif
 * de sa catégorie n'est pas renseigné dans la configuration.
 */
export function messageCostMicros(row: CostRow, prices: MetaPrices): number | null {
  if (billingOf(row) !== 'payant') return 0;
  const price = prices[row.pricingCategory as keyof MetaPrices];
  return price ?? null;
}

/** 28300 → « 0,0283 € » */
export function formatMicros(micros: number): string {
  const euros = micros / 1_000_000;
  return `${euros.toFixed(4).replace('.', ',')} €`;
}

export interface CostBucket {
  messages: number;
  /** Modèles (rappels, alertes…), qu'ils soient facturés ou non. */
  templates: number;
  payants: number;
  gratuits: number;
  inconnus: number;
  simules: number;
  echecs: number;
  /** Messages pris dans les 1 000 gratuits du mois (pricing.subtype = free_tier). */
  freeTier: number;
  costMicros: number;
  /** Messages facturés dont la catégorie n'a pas de tarif dans la configuration. */
  sansTarif: number;
}

const emptyBucket = (): CostBucket => ({
  messages: 0,
  templates: 0,
  payants: 0,
  gratuits: 0,
  inconnus: 0,
  simules: 0,
  echecs: 0,
  freeTier: 0,
  costMicros: 0,
  sansTarif: 0,
});

export function addToBucket(b: CostBucket, row: CostRow & { pricingSubtype: string | null }, prices: MetaPrices): void {
  b.messages += 1;
  if (row.type === 'template') b.templates += 1;
  const billing = billingOf(row);
  if (billing === 'payant') b.payants += 1;
  else if (billing === 'gratuit') b.gratuits += 1;
  else if (billing === 'inconnu') b.inconnus += 1;
  else if (billing === 'simule') b.simules += 1;
  else b.echecs += 1;
  if (row.pricingSubtype === 'free_tier') b.freeTier += 1;
  const cost = messageCostMicros(row, prices);
  if (cost === null) b.sansTarif += 1;
  else b.costMicros += cost;
}

export interface MessageForReport extends CostRow {
  pricingSubtype: string | null;
  numberLabel: string;
  appointmentId: string | null;
}

export interface CostReport {
  month: string;
  total: CostBucket;
  byNumber: Map<string, CostBucket>;
  byAppointment: Map<string, CostBucket>;
  /** Messages sans RDV lié (conversation abandonnée, messages au barber…). */
  withoutAppointment: CostBucket;
  /** RDV pris par le bot ce mois-ci. */
  bookings: number;
  /** Coût total du mois ÷ RDV pris par le bot (null s'il n'y en a aucun). */
  costPerBookingMicros: number | null;
}

/** Calcul pur du rapport à partir des messages du mois. */
export function buildCostReport(month: string, messages: MessageForReport[], bookings: number, prices: MetaPrices): CostReport {
  const total = emptyBucket();
  const byNumber = new Map<string, CostBucket>();
  const byAppointment = new Map<string, CostBucket>();
  const withoutAppointment = emptyBucket();
  for (const m of messages) {
    addToBucket(total, m, prices);
    if (!byNumber.has(m.numberLabel)) byNumber.set(m.numberLabel, emptyBucket());
    addToBucket(byNumber.get(m.numberLabel)!, m, prices);
    if (m.appointmentId) {
      if (!byAppointment.has(m.appointmentId)) byAppointment.set(m.appointmentId, emptyBucket());
      addToBucket(byAppointment.get(m.appointmentId)!, m, prices);
    } else {
      addToBucket(withoutAppointment, m, prices);
    }
  }
  return {
    month,
    total,
    byNumber,
    byAppointment,
    withoutAppointment,
    bookings,
    costPerBookingMicros: bookings > 0 ? Math.round(total.costMicros / bookings) : null,
  };
}

/** Début et fin (exclue) d'un mois « AAAA-MM », en heure de Paris. */
export function monthRange(month: string): { from: Date; to: Date } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`Mois invalide : « ${month} » (attendu AAAA-MM)`);
  const first = `${month}-01`;
  const [y, m] = month.split('-').map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  // Minuit heure de Paris (parisDateTime gère le changement d'heure).
  return { from: parisDateTime(first, 0), to: parisDateTime(next, 0) };
}

/**
 * Coût Meta d'une semaine, par salon (un message compte pour le salon du numéro d'envoi).
 * Pour Memolyou uniquement (`npm run couts`) : jamais dans le bilan envoyé aux barbers.
 */
export async function loadSalonCosts(db: Db, period: Period, prices: MetaPrices): Promise<Map<string, CostBucket>> {
  const rows = await db
    .select({
      status: outboundMessages.status,
      type: outboundMessages.type,
      billable: outboundMessages.billable,
      pricingType: outboundMessages.pricingType,
      pricingCategory: outboundMessages.pricingCategory,
      pricingSubtype: outboundMessages.pricingSubtype,
      salonName: salons.name,
    })
    .from(outboundMessages)
    .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, outboundMessages.whatsappNumberId))
    .leftJoin(barbers, eq(barbers.id, whatsappNumbers.barberId))
    .innerJoin(salons, eq(salons.id, sql`coalesce(${whatsappNumbers.salonId}, ${barbers.salonId})`))
    .where(and(gte(outboundMessages.createdAt, period.from), lt(outboundMessages.createdAt, period.to)))
    .orderBy(salons.name);
  const bySalon = new Map<string, CostBucket>();
  for (const row of rows) {
    if (!bySalon.has(row.salonName)) bySalon.set(row.salonName, emptyBucket());
    addToBucket(bySalon.get(row.salonName)!, row, prices);
  }
  return bySalon;
}

/** Lit les messages du mois en base et construit le rapport. */
export async function loadCostReport(db: Db, month: string, prices: MetaPrices): Promise<CostReport> {
  const { from, to } = monthRange(month);
  const rows = await db
    .select({
      status: outboundMessages.status,
      type: outboundMessages.type,
      billable: outboundMessages.billable,
      pricingType: outboundMessages.pricingType,
      pricingCategory: outboundMessages.pricingCategory,
      pricingSubtype: outboundMessages.pricingSubtype,
      appointmentId: outboundMessages.appointmentId,
      numberLabel: whatsappNumbers.displayPhoneNumber,
    })
    .from(outboundMessages)
    .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, outboundMessages.whatsappNumberId))
    .where(and(gte(outboundMessages.createdAt, from), lt(outboundMessages.createdAt, to)));
  const [b] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(appointments)
    .where(and(eq(appointments.source, 'bot'), gte(appointments.createdAt, from), lt(appointments.createdAt, to)));
  return buildCostReport(month, rows, b?.n ?? 0, prices);
}
