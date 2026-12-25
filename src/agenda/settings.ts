/**
 * Réglages modifiables depuis l'écran barber : horaires (pauses comprises), écart entre créneaux,
 * délai minimum, prestations, fiche du salon, fiche du loueur.
 * Chaque saisie est vérifiée ici avant d'aller en base (la base a aussi ses propres limites).
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { barbers, managerWindows, salons, services, supplements, workingHours } from '../db/schema.js';
import { forgetBarberWindows } from './staff.js';

export type Check<T> = { ok: true; value: T } | { ok: false; error: string };

// ---------------------------------------------------------------------------
// Horaires
// ---------------------------------------------------------------------------

export interface Range {
  start: string; // « 10:00 »
  end: string;
}

function parseClock(raw: string): number | null {
  const m = /^(\d{1,2})(?:[h:](\d{2})?)?$/.exec(raw.trim().toLowerCase());
  if (!m) return null;
  const h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/**
 * « 10h-13h, 14h-19h » (ou « 10:00-13:00 14:00-19:00 », « 10h-13h et 14h-19h ») → plages.
 * Vide = jour non travaillé. Les plages doivent être dans l'ordre et ne pas se chevaucher :
 * l'espace entre deux plages est une pause (aucun créneau proposé dedans).
 */
export function parseRanges(input: string): Check<Range[]> {
  const text = input
    .trim()
    .toLowerCase()
    .replace(/\bet\b/g, ',')
    .replace(/\s+à\s+/g, '-')
    .replace(/\s*[-–]\s*/g, '-');
  if (!text) return { ok: true, value: [] };
  const pieces = text.split(/[\s,;/]+/).filter(Boolean);
  const out: Range[] = [];
  let lastEnd = -1;
  for (const piece of pieces) {
    const m = /^(.+?)-(.+)$/.exec(piece);
    const start = m ? parseClock(m[1]!) : null;
    const end = m ? parseClock(m[2]!) : null;
    if (start === null || end === null) return { ok: false, error: `« ${piece} » : écris par exemple 10h-13h` };
    if (start >= end) return { ok: false, error: `« ${piece} » : la fin doit être après le début` };
    if (start < lastEnd) return { ok: false, error: 'Les plages se chevauchent ou ne sont pas dans l’ordre' };
    lastEnd = end;
    out.push({ start: clock(start), end: clock(end) });
  }
  if (out.length > 6) return { ok: false, error: '6 plages au maximum par jour' };
  return { ok: true, value: out };
}

/** « 10h-13h, 14h-19h » (pour pré-remplir le champ). */
export function formatRanges(ranges: { startTime: string; endTime: string }[]): string {
  const short = (t: string) => {
    const [h, m] = t.split(':') as [string, string];
    return m === '00' ? `${Number(h)}h` : `${Number(h)}h${m}`;
  };
  return ranges.map((r) => `${short(r.startTime)}-${short(r.endTime)}`).join(', ');
}

export async function loadWeekHours(db: Db, barberId: string) {
  return db
    .select({ weekday: workingHours.weekday, startTime: workingHours.startTime, endTime: workingHours.endTime })
    .from(workingHours)
    .where(eq(workingHours.barberId, barberId))
    .orderBy(asc(workingHours.weekday), asc(workingHours.startTime));
}

/** Remplace les horaires de toute la semaine (clé = jour ISO 1…7). Tout ou rien. */
export async function setWeekHours(db: Db, barberId: string, week: Map<number, Range[]>): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(workingHours).where(eq(workingHours.barberId, barberId));
    const rows = [...week.entries()].flatMap(([weekday, ranges]) =>
      ranges.map((r) => ({ barberId, weekday, startTime: r.start, endTime: r.end })),
    );
    if (rows.length > 0) await tx.insert(workingHours).values(rows);
  });
}

// ---------------------------------------------------------------------------
// Réglages des créneaux
// ---------------------------------------------------------------------------

export const SLOT_STEPS = [10, 15, 20, 30, 45, 60] as const;

export function checkBookingSettings(stepRaw: string, noticeRaw: string): Check<{ slotStepMinutes: number; minBookingNoticeMinutes: number }> {
  const step = Number(stepRaw);
  const notice = Number(noticeRaw);
  if (!(SLOT_STEPS as readonly number[]).includes(step)) return { ok: false, error: 'Écart entre créneaux invalide' };
  if (!Number.isInteger(notice) || notice < 0 || notice > 10080) return { ok: false, error: 'Délai minimum invalide' };
  return { ok: true, value: { slotStepMinutes: step, minBookingNoticeMinutes: notice } };
}

export async function updateBookingSettings(db: Db, barberId: string, v: { slotStepMinutes: number; minBookingNoticeMinutes: number }) {
  await db.update(barbers).set(v).where(eq(barbers.id, barberId));
}

// ---------------------------------------------------------------------------
// « T'es à l'heure ? » : numéro perso du barber, jours, marche / arrêt
// ---------------------------------------------------------------------------

/** « 06 12 34 56 78 », « +33 6 12… », « 0033… » → « 33612345678 » (format WhatsApp). Vide → null. */
export function parsePersonalPhone(raw: string): Check<string | null> {
  const text = raw.trim();
  if (!text) return { ok: true, value: null };
  if (!/^\+?[\d\s().-]+$/.test(text)) return { ok: false, error: 'Numéro invalide (ex. 06 12 34 56 78)' };
  let digits = text.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  else if (!text.startsWith('+') && /^0\d{9}$/.test(digits)) digits = `33${digits.slice(1)}`;
  if (!/^[1-9]\d{9,14}$/.test(digits)) return { ok: false, error: 'Numéro invalide (ex. 06 12 34 56 78)' };
  return { ok: true, value: digits };
}

export interface DelayCheckInput {
  personalPhone: string | null;
  delayCheckEnabled: boolean;
  delayCheckDays: number[];
}

export function checkDelayCheckSettings(f: Record<string, string | undefined>): Check<DelayCheckInput> {
  const phone = parsePersonalPhone(f.perso ?? '');
  if (!phone.ok) return phone;
  const days = [1, 2, 3, 4, 5, 6, 7].filter((d) => f[`verif${d}`] === 'on');
  const enabled = f.verif === 'on';
  if (enabled && phone.value && days.length === 0) return { ok: false, error: 'Choisis au moins un jour, ou coupe la question' };
  return { ok: true, value: { personalPhone: phone.value, delayCheckEnabled: enabled, delayCheckDays: days } };
}

export async function updateDelayCheckSettings(db: Db, barberId: string, v: DelayCheckInput) {
  await db.transaction(async (tx) => {
    const [before] = await tx.select({ phone: barbers.personalPhone }).from(barbers).where(eq(barbers.id, barberId));
    await tx.update(barbers).set(v).where(eq(barbers.id, barberId));
    if (!before || before.phone === v.personalPhone) return;
    await forgetBarberWindows(tx, barberId);
    // Gérant qui coupe : un seul numéro perso, celui du bilan suit.
    const [managed] = await tx.select({ id: salons.id }).from(salons).where(eq(salons.managerBarberId, barberId));
    if (!managed) return;
    await tx.update(salons).set({ managerPhone: v.personalPhone }).where(eq(salons.id, managed.id));
    await tx.delete(managerWindows).where(eq(managerWindows.salonId, managed.id));
  });
}

// ---------------------------------------------------------------------------
// Prestations
// ---------------------------------------------------------------------------

/** Au-delà, WhatsApp coupe le nom dans les listes. */
export const SERVICE_NAME_MAX = 24;

/** « 20 », « 20,50 », « 20.5 », « 20 € » → centimes. */
export function parsePrice(raw: string): number | null {
  const m = /^(\d{1,4})(?:[.,](\d{1,2}))?$/.exec(raw.replace(/€/g, '').trim());
  if (!m) return null;
  return Number(m[1]) * 100 + (m[2] ? Number(m[2].padEnd(2, '0')) : 0);
}

export interface ServiceInput {
  name: string;
  durationMinutes: number;
  priceCents: number;
}

export function checkService(nameRaw: string, durationRaw: string, priceRaw: string): Check<ServiceInput> {
  const name = nameRaw.trim().replace(/\s+/g, ' ');
  if (!name) return { ok: false, error: 'Donne un nom à la prestation' };
  if ([...name].length > SERVICE_NAME_MAX) return { ok: false, error: `Nom trop long (${SERVICE_NAME_MAX} caractères max)` };
  const durationMinutes = Number(durationRaw);
  if (!Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 480 || durationMinutes % 5 !== 0) {
    return { ok: false, error: 'Durée invalide (de 5 à 480 min, par 5 min)' };
  }
  const priceCents = parsePrice(priceRaw);
  if (priceCents === null) return { ok: false, error: 'Prix invalide (ex. 20 ou 20,50)' };
  return { ok: true, value: { name, durationMinutes, priceCents } };
}

export async function listServices(db: Db, barberId: string) {
  return db
    .select()
    .from(services)
    .where(eq(services.barberId, barberId))
    .orderBy(asc(services.sortOrder), asc(services.createdAt));
}

export type SaveServiceResult = 'ok' | 'introuvable' | 'derniere';

/**
 * Ajoute (sans `serviceId`) ou modifie une prestation de ce barber. Couper sa dernière prestation
 * active est refusé (« derniere ») : ses clients recevraient « Les RDV en ligne ne sont pas encore
 * ouverts ici ».
 */
export async function saveService(
  db: Db,
  barberId: string,
  input: ServiceInput & { serviceId?: string | null; active: boolean },
): Promise<SaveServiceResult> {
  const values = { name: input.name, durationMinutes: input.durationMinutes, priceCents: input.priceCents, active: input.active };
  if (input.serviceId) {
    if (!input.active) {
      const active = (await listServices(db, barberId)).filter((s) => s.active);
      if (active.length === 1 && active[0]!.id === input.serviceId) return 'derniere';
    }
    const rows = await db
      .update(services)
      .set(values)
      .where(and(eq(services.id, input.serviceId), eq(services.barberId, barberId)))
      .returning({ id: services.id });
    return rows.length > 0 ? 'ok' : 'introuvable';
  }
  const existing = await listServices(db, barberId);
  const sortOrder = existing.reduce((m, s) => Math.max(m, s.sortOrder), 0) + 1;
  await db.insert(services).values({ ...values, barberId, sortOrder });
  return 'ok';
}

// ---------------------------------------------------------------------------
// Fiches (salon, loueur)
// ---------------------------------------------------------------------------

/** Champ texte facultatif : vide → null, sinon limité à `max` caractères. */
function optText(raw: string | undefined, max: number, label: string): Check<string | null> {
  const v = (raw ?? '').trim().replace(/\s+/g, ' ');
  if (!v) return { ok: true, value: null };
  if ([...v].length > max) return { ok: false, error: `${label} : ${max} caractères max` };
  return { ok: true, value: v };
}

function optAge(raw: string | undefined): Check<number | null> {
  const v = (raw ?? '').trim();
  if (!v) return { ok: true, value: null };
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 17) return { ok: false, error: 'Âge minimum : de 1 à 17 ans' };
  return { ok: true, value: n };
}

export interface RenterProfile {
  paymentMethods: string | null;
  displayedPrices: string | null;
  childMinAge: number | null;
  latePolicy: string | null;
}

export interface SalonProfileInput extends RenterProfile {
  address: string | null;
  accessInfo: string | null;
  googleReviewUrl: string | null;
  reviewPsEnabled: boolean;
}

function collect<T extends object>(checks: { [K in keyof T]: Check<T[K]> }): Check<T> {
  const value = {} as T;
  for (const key of Object.keys(checks) as (keyof T)[]) {
    const c = checks[key];
    if (!c.ok) return c;
    value[key] = c.value;
  }
  return { ok: true, value };
}

export function checkRenterProfile(f: Record<string, string | undefined>): Check<RenterProfile> {
  return collect<RenterProfile>({
    paymentMethods: optText(f.paiement, 120, 'Moyens de paiement'),
    displayedPrices: optText(f.tarifs, 300, 'Tarifs'),
    childMinAge: optAge(f.age),
    latePolicy: optText(f.retard, 200, 'Règle de retard'),
  });
}

export function checkSalonProfile(f: Record<string, string | undefined>): Check<SalonProfileInput> {
  const renter = checkRenterProfile(f);
  if (!renter.ok) return renter;
  const url = optText(f.avis, 300, 'Lien d’avis');
  if (url.ok && url.value && !/^https:\/\/\S+$/.test(url.value)) return { ok: false, error: 'Le lien d’avis doit commencer par https://' };
  const rest = collect<Omit<SalonProfileInput, keyof RenterProfile | 'reviewPsEnabled'>>({
    address: optText(f.adresse, 150, 'Adresse'),
    accessInfo: optText(f.acces, 120, 'Accès'),
    googleReviewUrl: url,
  });
  if (!rest.ok) return rest;
  return { ok: true, value: { ...renter.value, ...rest.value, reviewPsEnabled: f.ps_avis === 'on' } };
}

export async function updateSalonProfile(db: Db, salonId: string, v: SalonProfileInput) {
  await db.update(salons).set(v).where(eq(salons.id, salonId));
}

// ---------------------------------------------------------------------------
// Bilan du dimanche : heure d'envoi, numéro perso du gérant
// ---------------------------------------------------------------------------

export interface SummarySettings {
  summaryTime: string;
  managerPhone: string | null;
}

export function checkSummarySettings(f: Record<string, string | undefined>): Check<SummarySettings> {
  const phone = parsePersonalPhone(f.gerant ?? '');
  if (!phone.ok) return phone;
  const time = (f.heure ?? '').trim();
  if (!/^(20|21|22):[0-5]\d$|^23:([0-2]\d|30)$/.test(time)) return { ok: false, error: 'Heure du bilan : entre 20h et 23h30' };
  return { ok: true, value: { summaryTime: time, managerPhone: phone.value } };
}

export async function updateSummarySettings(db: Db, salonId: string, v: SummarySettings): Promise<void> {
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select({ phone: salons.managerPhone, barberId: salons.managerBarberId })
      .from(salons)
      .where(eq(salons.id, salonId));
    await tx.update(salons).set(v).where(eq(salons.id, salonId));
    // Autre numéro : la fenêtre de 24 h de l'ancien ne vaut rien pour le nouveau.
    if (!before || before.phone === v.managerPhone) return;
    await tx.delete(managerWindows).where(eq(managerWindows.salonId, salonId));
    // Gérant qui coupe : un seul numéro perso, celui de sa fiche de barber suit.
    if (!before.barberId) return;
    await tx.update(barbers).set({ personalPhone: v.managerPhone }).where(eq(barbers.id, before.barberId));
    await forgetBarberWindows(tx, before.barberId);
  });
}

// ---------------------------------------------------------------------------
// Report vers un collègue (coupé par défaut)
// ---------------------------------------------------------------------------

/** Loueur : ses deux interrupteurs. */
export async function updateRenterReferral(db: Db, barberId: string, v: { send: boolean; receive: boolean }) {
  await db
    .update(barbers)
    .set({ colleagueReferralEnabled: v.send, colleagueReceiveEnabled: v.receive })
    .where(eq(barbers.id, barberId));
}

/** Salariés et apprentis : un seul interrupteur, celui du gérant. */
export async function updateSalonReferral(db: Db, salonId: string, enabled: boolean) {
  await db.update(salons).set({ colleagueReferralEnabled: enabled }).where(eq(salons.id, salonId));
}

export async function updateRenterProfile(db: Db, barberId: string, v: RenterProfile) {
  await db.update(barbers).set(v).where(eq(barbers.id, barberId));
}

// ---------------------------------------------------------------------------
// Suppléments (« + barbe ») : cumulables, ils ajoutent leur durée et leur prix
// ---------------------------------------------------------------------------

export function checkSupplement(nameRaw: string, durationRaw: string, priceRaw: string): Check<ServiceInput> {
  const name = nameRaw.trim().replace(/\s+/g, ' ');
  if (!name) return { ok: false, error: 'Donne un nom au supplément' };
  if ([...name].length > SERVICE_NAME_MAX) return { ok: false, error: `Nom trop long (${SERVICE_NAME_MAX} caractères max)` };
  const durationMinutes = Number(durationRaw);
  if (!durationRaw.trim() || !Number.isInteger(durationMinutes) || durationMinutes < 0 || durationMinutes > 240 || durationMinutes % 5 !== 0) {
    return { ok: false, error: 'Durée invalide (de 0 à 240 min, par 5 min)' };
  }
  const priceCents = parsePrice(priceRaw);
  if (priceCents === null) return { ok: false, error: 'Prix invalide (ex. 5 ou 7,50)' };
  return { ok: true, value: { name, durationMinutes, priceCents } };
}

export async function listSupplements(db: Db, barberId: string) {
  return db
    .select()
    .from(supplements)
    .where(eq(supplements.barberId, barberId))
    .orderBy(asc(supplements.sortOrder), asc(supplements.createdAt));
}

/** Ajoute (sans `supplementId`) ou modifie un supplément de ce barber. */
export async function saveSupplement(
  db: Db,
  barberId: string,
  v: ServiceInput & { supplementId?: string | null; active: boolean },
): Promise<'ok' | 'introuvable'> {
  const values = { name: v.name, durationMinutes: v.durationMinutes, priceCents: v.priceCents, active: v.active };
  if (v.supplementId) {
    const rows = await db
      .update(supplements)
      .set(values)
      .where(and(eq(supplements.id, v.supplementId), eq(supplements.barberId, barberId)))
      .returning({ id: supplements.id });
    return rows.length > 0 ? 'ok' : 'introuvable';
  }
  const sortOrder = (await listSupplements(db, barberId)).length;
  await db.insert(supplements).values({ barberId, ...values, sortOrder });
  return 'ok';
}

/** Les suppléments choisis sur un RDV, additionnés. Null si l'un d'eux n'est pas proposé par ce barber. */
export async function pickSupplements(
  db: Db,
  barberId: string,
  ids: string[],
): Promise<{ names: string | null; minutes: number; cents: number } | null> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return { names: null, minutes: 0, cents: 0 };
  const rows = await db
    .select()
    .from(supplements)
    .where(and(eq(supplements.barberId, barberId), eq(supplements.active, true), inArray(supplements.id, wanted)))
    .orderBy(asc(supplements.sortOrder), asc(supplements.createdAt));
  if (rows.length !== wanted.length) return null;
  return {
    names: rows.map((r) => r.name).join(' + '),
    minutes: rows.reduce((sum, r) => sum + r.durationMinutes, 0),
    cents: rows.reduce((sum, r) => sum + r.priceCents, 0),
  };
}
