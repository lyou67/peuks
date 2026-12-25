/**
 * Installe un salon à partir de son fichier de configuration. RELANÇABLE : elle n'ajoute que ce qui
 * manque, ne modifie jamais ce qui existe, et liste les différences entre le fichier et la base.
 * Seule exception, demandée explicitement : remplacer les horaires ou les prix.
 *
 * Tout se fait dans une seule transaction, annulée à la fin si on ne fait que regarder : l'aperçu
 * est donc exactement ce qui serait écrit.
 */
import { and, asc, eq, ilike, isNull } from 'drizzle-orm';
import { formatRanges, listServices, listSupplements, loadWeekHours, saveService, saveSupplement, setWeekHours } from '../agenda/settings.js';
import { linkManagerBarber } from '../agenda/staff.js';
import type { Db } from '../db/client.js';
import { accessLinks, barbers, salons, services, supplements, whatsappNumbers } from '../db/schema.js';
import { prix } from '../messages/fr.js';
import { createAccessLink } from '../web/access.js';
import { sameName, WEEKDAY_KEYS, type BarberConfig, type InstallConfig, type NumberConfig } from './config.js';

export interface InstallReport {
  added: string[];
  replaced: string[];
  /** Le fichier et la base ne disent pas la même chose : la base est gardée. */
  differences: string[];
  warnings: string[];
  /** Personnes sans lien d'accès actif. `token` seulement si on a vraiment écrit. */
  links: { who: string; token: string | null }[];
  /** Personnes qui en ont déjà un (il ne peut pas être réaffiché). */
  alreadyLinked: string[];
}

export interface InstallOptions {
  apply: boolean;
  replaceHours: boolean;
  replacePrices: boolean;
  now: Date;
}

class Rollback extends Error {
  constructor() {
    super('aperçu');
  }
}

export async function installSalon(db: Db, config: InstallConfig, opts: InstallOptions): Promise<InstallReport> {
  const report: InstallReport = { added: [], replaced: [], differences: [], warnings: [], links: [], alreadyLinked: [] };
  try {
    await db.transaction(async (tx) => {
      await run(tx, config, opts, report);
      if (!opts.apply) throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
  return report;
}

async function run(db: Db, config: InstallConfig, opts: InstallOptions, report: InstallReport): Promise<void> {
  const { added, differences } = report;
  const shown = (v: unknown) => (v === null || v === '' ? 'vide' : typeof v === 'boolean' ? (v ? 'oui' : 'non') : `« ${String(v)} »`);
  const differ = (what: string, inDb: unknown, inFile: unknown) => differences.push(`${what} : en base ${shown(inDb)}, dans le fichier ${shown(inFile)}`);

  /** Remplit les champs vides ; signale ceux qui diffèrent. */
  function fill<T extends Record<string, unknown>>(what: string, current: T, wanted: Partial<T>): Partial<T> {
    const patch: Partial<T> = {};
    for (const [key, value] of Object.entries(wanted) as [keyof T & string, T[keyof T]][]) {
      if (value === null || value === '') continue;
      if (current[key] === null || current[key] === '') {
        patch[key] = value as Partial<T>[keyof T & string];
        added.push(`${what} : ${key}`);
      } else if (current[key] !== value) {
        differ(`${what}, ${key}`, current[key], value);
      }
    }
    return patch;
  }

  // --- Salon ---------------------------------------------------------------
  const found = await db.select().from(salons).where(ilike(salons.name, config.salon.name.replace(/[\\%_]/g, '\\$&')));
  if (found.length > 1) throw new Error(`${found.length} salons s’appellent « ${config.salon.name} » : à régler à la main.`);
  let salon = found[0];
  const { reviewPsEnabled, ...profile } = config.salon.profile;
  if (!salon) {
    const statuses = config.barbers.map((b) => b.status);
    const mode = statuses.every((s) => s === 'loueur') ? 'loueur' : statuses.includes('loueur') ? 'mixte' : 'salon';
    [salon] = await db
      .insert(salons)
      .values({ name: config.salon.name, mode, colleagueReferralEnabled: config.salon.referral, reviewPsEnabled, ...profile })
      .returning();
    added.push(`salon « ${config.salon.name} »`);
  } else {
    const patch = fill('salon', salon, profile);
    if (Object.keys(patch).length > 0) await db.update(salons).set(patch).where(eq(salons.id, salon.id));
    if (salon.colleagueReferralEnabled !== config.salon.referral) differ('salon, report vers un collègue', salon.colleagueReferralEnabled, config.salon.referral);
    if (salon.reviewPsEnabled !== reviewPsEnabled) differ('salon, PS avis Google', salon.reviewPsEnabled, reviewPsEnabled);
  }
  const salonId = salon!.id;

  // --- Barbers -------------------------------------------------------------
  const existing = await db.select().from(barbers).where(eq(barbers.salonId, salonId)).orderBy(asc(barbers.createdAt));
  const ids = new Map<string, string>();
  for (const wanted of config.barbers) {
    const matches = existing.filter((b) => sameName(b.firstName, wanted.firstName));
    if (matches.length > 1) throw new Error(`Deux fiches « ${wanted.firstName} » dans ce salon : à régler à la main.`);
    const current = matches[0];
    if (current && !current.active) {
      differences.push(`${wanted.firstName} : parti du salon dans la base (npm run barber:depart -- --retour pour le faire revenir)`);
      continue;
    }
    ids.set(wanted.firstName, await installBarber(db, salonId, current, wanted, opts, report, fill, differ));
  }
  for (const b of existing) {
    if (b.active && !config.barbers.some((w) => sameName(w.firstName, b.firstName))) differences.push(`${b.firstName} : en base, pas dans le fichier`);
  }

  if (config.salonNumber) await installNumber(db, { salonId }, 'numéro du salon', config.salonNumber, report);

  // --- Gérant --------------------------------------------------------------
  const manager = config.manager;
  if (manager) {
    const [current] = await db.select().from(salons).where(eq(salons.id, salonId));
    const patch = fill('gérant', current!, { managerFirstName: manager.firstName, managerPhone: manager.phone });
    if (Object.keys(patch).length > 0) await db.update(salons).set(patch).where(eq(salons.id, salonId));
    const wantedId = manager.barber ? config.barbers.find((b) => sameName(b.firstName, manager.barber!))?.firstName : undefined;
    const barberId = wantedId ? ids.get(wantedId) : undefined;
    if (barberId && !current!.managerBarberId) {
      const linked = await linkManagerBarber(db, { salonId, barberId, now: opts.now });
      added.push(`gérant relié à la fiche de ${manager.barber}`);
      if (linked.revokedLinks > 0) report.warnings.push(`${linked.revokedLinks} lien(s) barber de ${manager.barber} coupé(s) : il garde celui du gérant.`);
      if (linked.phoneConflict) report.warnings.push('Le numéro perso du gérant et celui de sa fiche diffèrent.');
    } else if (barberId && current!.managerBarberId !== barberId) {
      differences.push(`gérant : déjà relié à une autre fiche que ${manager.barber}`);
    }
  }

  await checkOpen(db, salonId, report);
  await installLinks(db, salonId, opts, report);
}

type Fill = <T extends Record<string, unknown>>(what: string, current: T, wanted: Partial<T>) => Partial<T>;

async function installBarber(
  db: Db,
  salonId: string,
  current: typeof barbers.$inferSelect | undefined,
  wanted: BarberConfig,
  opts: InstallOptions,
  report: InstallReport,
  fill: Fill,
  differ: (what: string, inDb: unknown, inFile: unknown) => void,
): Promise<string> {
  const { added, differences, replaced } = report;
  const name = wanted.firstName;
  let id = current?.id;
  if (!current) {
    const [row] = await db
      .insert(barbers)
      .values({ salonId, firstName: name, status: wanted.status, personalPhone: wanted.personalPhone, ...(wanted.profile ?? {}) })
      .returning({ id: barbers.id });
    id = row!.id;
    added.push(`${name} (${wanted.status})`);
  } else {
    if (current.status !== wanted.status) differ(`${name}, statut (npm run barber:statut)`, current.status, wanted.status);
    const patch = fill(name, current, { personalPhone: wanted.personalPhone, ...(current.status === 'loueur' ? (wanted.profile ?? {}) : {}) });
    if (Object.keys(patch).length > 0) await db.update(barbers).set(patch).where(eq(barbers.id, current.id));
  }
  const barberId = id!;

  // Horaires : la semaine entière d'un bloc.
  const describe = (week: Map<number, { startTime: string; endTime: string }[]>) =>
    WEEKDAY_KEYS.map((day, i) => ({ day, ranges: week.get(i + 1) ?? [] }))
      .filter((d) => d.ranges.length > 0)
      .map((d) => `${d.day} ${formatRanges(d.ranges)}`)
      .join(' ; ');
  const rows = await loadWeekHours(db, barberId);
  const inDb = new Map<number, { startTime: string; endTime: string }[]>();
  for (const r of rows) inDb.set(r.weekday, [...(inDb.get(r.weekday) ?? []), r]);
  const inFile = new Map([...wanted.hours].map(([day, ranges]) => [day, ranges.map((r) => ({ startTime: r.start, endTime: r.end }))]));
  if (rows.length === 0) {
    await setWeekHours(db, barberId, wanted.hours);
    added.push(`${name} : horaires (${describe(inFile)})`);
  } else if (describe(inDb) !== describe(inFile)) {
    if (opts.replaceHours) {
      await setWeekHours(db, barberId, wanted.hours);
      replaced.push(`${name}, horaires : « ${describe(inDb)} » → « ${describe(inFile)} »`);
    } else differ(`${name}, horaires`, describe(inDb), describe(inFile));
  }

  // Prestations : reconnues à leur nom.
  const list = await listServices(db, barberId);
  for (const s of wanted.services) {
    const known = list.find((o) => sameName(o.name, s.name));
    if (!known) {
      await saveService(db, barberId, { ...s, active: true });
      added.push(`${name} : ${s.name} (${s.durationMinutes} min, ${prix(s.priceCents)})`);
      continue;
    }
    if (!known.active) differences.push(`${name}, ${s.name} : désactivée en base`);
    if (known.durationMinutes !== s.durationMinutes) differ(`${name}, ${s.name}, durée en min`, known.durationMinutes, s.durationMinutes);
    if (known.priceCents !== s.priceCents) {
      if (opts.replacePrices) {
        await db.update(services).set({ priceCents: s.priceCents }).where(eq(services.id, known.id));
        replaced.push(`${name}, ${s.name} : ${prix(known.priceCents)} → ${prix(s.priceCents)}`);
      } else differ(`${name}, ${s.name}, prix`, prix(known.priceCents), prix(s.priceCents));
    }
  }
  for (const o of list) {
    if (o.active && !wanted.services.some((s) => sameName(s.name, o.name))) differences.push(`${name}, ${o.name} : en base, pas dans le fichier`);
  }

  // Suppléments : reconnus à leur nom, comme les prestations.
  const extras = await listSupplements(db, barberId);
  for (const s of wanted.supplements) {
    const known = extras.find((o) => sameName(o.name, s.name));
    if (!known) {
      await saveSupplement(db, barberId, { ...s, active: true });
      added.push(`${name} : supplément ${s.name} (+${s.durationMinutes} min, +${prix(s.priceCents)})`);
      continue;
    }
    if (!known.active) differences.push(`${name}, supplément ${s.name} : désactivé en base`);
    if (known.durationMinutes !== s.durationMinutes) differ(`${name}, supplément ${s.name}, durée en min`, known.durationMinutes, s.durationMinutes);
    if (known.priceCents !== s.priceCents) {
      if (opts.replacePrices) {
        await db.update(supplements).set({ priceCents: s.priceCents }).where(eq(supplements.id, known.id));
        replaced.push(`${name}, supplément ${s.name} : ${prix(known.priceCents)} → ${prix(s.priceCents)}`);
      } else differ(`${name}, supplément ${s.name}, prix`, prix(known.priceCents), prix(s.priceCents));
    }
  }
  for (const o of extras) {
    if (o.active && !wanted.supplements.some((s) => sameName(s.name, o.name))) differences.push(`${name}, supplément ${o.name} : en base, pas dans le fichier`);
  }

  if (wanted.number) await installNumber(db, { barberId }, `numéro de ${name}`, wanted.number, report);
  return barberId;
}

/** Ajoute le numéro s'il n'existe pas ET que ce barber (ou le salon) n'en a pas déjà un autre. */
async function installNumber(
  db: Db,
  owner: { barberId: string } | { salonId: string },
  what: string,
  wanted: NumberConfig,
  report: InstallReport,
): Promise<void> {
  const ownerIs = 'barberId' in owner ? eq(whatsappNumbers.barberId, owner.barberId) : eq(whatsappNumbers.salonId, owner.salonId);
  const [same] = await db.select().from(whatsappNumbers).where(eq(whatsappNumbers.phoneNumberId, wanted.phoneNumberId));
  if (same) {
    const mine = 'barberId' in owner ? same.barberId === owner.barberId : same.salonId === owner.salonId;
    if (!mine) report.differences.push(`${what} : ce phoneNumberId est déjà branché ailleurs`);
    else if (!same.active) report.differences.push(`${what} : désactivé en base`);
    return;
  }
  const [other] = await db.select({ display: whatsappNumbers.displayPhoneNumber }).from(whatsappNumbers).where(and(ownerIs, eq(whatsappNumbers.active, true)));
  if (other) {
    report.differences.push(`${what} : un autre numéro est déjà branché en base (${other.display})`);
    return;
  }
  await db
    .insert(whatsappNumbers)
    .values({ phoneNumberId: wanted.phoneNumberId, displayPhoneNumber: wanted.display, kind: wanted.kind, wabaId: wanted.wabaId, ...owner });
  report.added.push(`${what} : ${wanted.display}`);
}

/** Ce qui ferait répondre « Les RDV en ligne ne sont pas encore ouverts ici », ou aucun créneau. */
async function checkOpen(db: Db, salonId: string, report: InstallReport): Promise<void> {
  const team = await db.select().from(barbers).where(and(eq(barbers.salonId, salonId), eq(barbers.active, true)));
  const [salonNumber] = await db
    .select({ id: whatsappNumbers.id })
    .from(whatsappNumbers)
    .where(and(eq(whatsappNumbers.salonId, salonId), eq(whatsappNumbers.active, true)));
  let chairs = 0;
  for (const b of team) {
    const open = (await listServices(db, b.id)).some((s) => s.active);
    const works = (await loadWeekHours(db, b.id)).length > 0;
    if (!open) report.warnings.push(`${b.firstName} n’a aucune prestation active : ses RDV ne sont pas ouverts.`);
    if (!works) report.warnings.push(`${b.firstName} n’a pas d’horaires : aucun créneau n’est proposé.`);
    if (open && b.status !== 'loueur') chairs++;
    const [own] = await db
      .select({ id: whatsappNumbers.id })
      .from(whatsappNumbers)
      .where(and(eq(whatsappNumbers.barberId, b.id), eq(whatsappNumbers.active, true)));
    if (!own && (b.status === 'loueur' || !salonNumber)) report.warnings.push(`${b.firstName} : aucun numéro où ses clients peuvent réserver.`);
  }
  if (salonNumber && chairs === 0) report.warnings.push('Numéro du salon : aucun salarié ne peut y être proposé.');
}

/** Un lien pour chaque personne qui n'en a pas d'actif : une personne = un lien. */
async function installLinks(db: Db, salonId: string, opts: InstallOptions, report: InstallReport): Promise<void> {
  const [salon] = await db.select().from(salons).where(eq(salons.id, salonId));
  const active = await db
    .select({ role: accessLinks.role, barberId: accessLinks.barberId })
    .from(accessLinks)
    .where(and(eq(accessLinks.salonId, salonId), isNull(accessLinks.revokedAt)));
  const team = await db.select().from(barbers).where(and(eq(barbers.salonId, salonId), eq(barbers.active, true))).orderBy(asc(barbers.firstName));

  const people: { who: string; role: 'gerant' | 'barber'; barberId?: string }[] = [];
  if (salon!.managerFirstName) people.push({ who: `${salon!.managerFirstName} (gérant)`, role: 'gerant' });
  for (const b of team) {
    if (b.id !== salon!.managerBarberId) people.push({ who: `${b.firstName} (${b.status})`, role: 'barber', barberId: b.id });
  }
  for (const p of people) {
    const has = active.some((l) => l.role === p.role && (p.role === 'gerant' || l.barberId === p.barberId));
    if (has) {
      report.alreadyLinked.push(p.who);
      continue;
    }
    const token = opts.apply
      ? (await createAccessLink(db, { role: p.role, salonId, ...(p.barberId ? { barberId: p.barberId } : {}) })).token
      : null;
    report.links.push({ who: p.who, token });
  }
}
