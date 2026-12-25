/**
 * Lecture et vérification du fichier d'installation d'un salon (salons/<nom>.json). Tout est vérifié
 * avant d'ouvrir la base : une clé mal écrite est une erreur, pas un réglage oublié en silence.
 */
import { PAYMENT_FIELDS, PAYMENT_METHODS, type PaymentMethod } from '../agenda/payment.js';
import {
  checkRenterProfile,
  checkSalonProfile,
  checkService,
  checkSupplement,
  parsePersonalPhone,
  parseRanges,
  type Range,
  type RenterProfile,
  type SalonProfileInput,
  type ServiceInput,
} from '../agenda/settings.js';

export const WEEKDAY_KEYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'] as const;
const STATUSES = ['salarie', 'apprenti', 'loueur'] as const;
const NUMBER_KINDS = ['test', 'coexistence', 'sim_dediee'] as const;

export interface NumberConfig {
  phoneNumberId: string;
  display: string;
  kind: (typeof NUMBER_KINDS)[number];
  wabaId: string | null;
}

export interface BarberConfig {
  firstName: string;
  status: (typeof STATUSES)[number];
  personalPhone: string | null;
  number: NumberConfig | null;
  /** Jour ISO (1 = lundi) → plages. Jour absent = fermé. */
  hours: Map<number, Range[]>;
  services: ServiceInput[];
  supplements: ServiceInput[];
  /** Fiche propre : loueur seulement. */
  profile: RenterProfile | null;
}

export interface InstallConfig {
  salon: { name: string; referral: boolean; profile: SalonProfileInput };
  salonNumber: NumberConfig | null;
  manager: { firstName: string; phone: string | null; barber: string | null } | null;
  barbers: BarberConfig[];
}

export type ParsedConfig = { ok: true; config: InstallConfig } | { ok: false; errors: string[] };

type Obj = Record<string, unknown>;

export const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function parseInstallConfig(raw: unknown): ParsedConfig {
  const errors: string[] = [];
  const fail = (where: string, what: string) => void errors.push(`${where} : ${what}`);

  const object = (value: unknown, where: string, keys: string[]): Obj => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      fail(where, 'bloc manquant ou mal écrit');
      return {};
    }
    for (const key of Object.keys(value)) if (!keys.includes(key)) fail(where, `clé inconnue « ${key} »`);
    return value as Obj;
  };
  const text = (value: unknown, where: string, max: number, required = false): string => {
    if (value === undefined || value === null || value === '') {
      if (required) fail(where, 'obligatoire');
      return '';
    }
    if (typeof value !== 'string' && typeof value !== 'number') {
      fail(where, 'doit être du texte');
      return '';
    }
    const v = String(value).trim().replace(/\s+/g, ' ');
    if ([...v].length > max) fail(where, `${max} caractères max`);
    if (required && !v) fail(where, 'obligatoire');
    return v;
  };
  const flag = (value: unknown, where: string, fallback: boolean): boolean => {
    if (value === undefined) return fallback;
    if (typeof value !== 'boolean') fail(where, 'true ou false');
    return value === true;
  };
  const phone = (value: unknown, where: string): string | null => {
    const parsed = parsePersonalPhone(text(value, where, 30));
    if (!parsed.ok) fail(where, parsed.error);
    return parsed.ok ? parsed.value : null;
  };
  const number = (value: unknown, where: string): NumberConfig | null => {
    if (value === undefined || value === null) return null;
    const n = object(value, where, ['phoneNumberId', 'affiche', 'type', 'wabaId']);
    const phoneNumberId = text(n.phoneNumberId, `${where}.phoneNumberId`, 40, true);
    if (phoneNumberId && !/^\d+$/.test(phoneNumberId)) fail(`${where}.phoneNumberId`, 'seulement des chiffres (celui de Meta)');
    const kind = text(n.type, `${where}.type`, 20, true) as NumberConfig['kind'];
    if (kind && !NUMBER_KINDS.includes(kind)) fail(`${where}.type`, NUMBER_KINDS.join(', '));
    return { phoneNumberId, display: text(n.affiche, `${where}.affiche`, 30, true), kind, wabaId: text(n.wabaId, `${where}.wabaId`, 40) || null };
  };
  const profileFields = ['paiement', 'tarifs', 'regleRetard'];
  // « paiement » : une liste, avec « CB », « Espèces » ou les deux. Rendue comme les cases de l'écran.
  const paymentBoxes = (value: unknown, where: string): Record<string, string> => {
    if (value === undefined || value === null) return {};
    if (!Array.isArray(value) || value.some((m) => !PAYMENT_METHODS.includes(m))) {
      fail(where, `une liste avec « ${PAYMENT_METHODS.join(' », « ')} » ou les deux`);
      return {};
    }
    return Object.fromEntries((value as PaymentMethod[]).map((m) => [PAYMENT_FIELDS[m], 'on']));
  };
  const profileForm = (o: Obj, where: string) => ({
    ...paymentBoxes(o.paiement, `${where}.paiement`),
    tarifs: text(o.tarifs, `${where}.tarifs`, 300),
    retard: text(o.regleRetard, `${where}.regleRetard`, 200),
  });

  const root = object(raw, 'fichier', ['salon', 'numeroSalon', 'gerant', 'barbers']);

  const s = object(root.salon, 'salon', ['nom', 'adresse', 'acces', 'lienAvisGoogle', 'psAvis', 'reportCollegue', ...profileFields]);
  const name = text(s.nom, 'salon.nom', 80, true);
  const salonForm = {
    ...profileForm(s, 'salon'),
    adresse: text(s.adresse, 'salon.adresse', 150),
    acces: text(s.acces, 'salon.acces', 120),
    avis: text(s.lienAvisGoogle, 'salon.lienAvisGoogle', 300),
    ps_avis: flag(s.psAvis, 'salon.psAvis', true) ? 'on' : '',
  };
  const salonProfile = checkSalonProfile(salonForm);
  if (!salonProfile.ok) fail('salon', salonProfile.error);
  const referral = flag(s.reportCollegue, 'salon.reportCollegue', false);

  const list = Array.isArray(root.barbers) ? root.barbers : [];
  if (list.length === 0) fail('barbers', 'au moins un barber');
  const barbers: BarberConfig[] = [];
  list.forEach((value, i) => {
    const at = `barbers[${i + 1}]`;
    const b = object(value, at, ['prenom', 'statut', 'telephonePerso', 'numero', 'horaires', 'prestations', 'supplements', ...profileFields]);
    const firstName = text(b.prenom, `${at}.prenom`, 20, true);
    const where = firstName || at;
    if (barbers.some((other) => sameName(other.firstName, firstName))) fail(where, 'deux barbers ont ce prénom');
    const status = text(b.statut, `${where}.statut`, 10, true) as BarberConfig['status'];
    if (status && !STATUSES.includes(status)) fail(`${where}.statut`, STATUSES.join(', '));

    const hours = new Map<number, Range[]>();
    const h = object(b.horaires, `${where}.horaires`, [...WEEKDAY_KEYS]);
    WEEKDAY_KEYS.forEach((day, index) => {
      const ranges = parseRanges(text(h[day], `${where}.horaires.${day}`, 100));
      if (!ranges.ok) fail(`${where}.horaires.${day}`, ranges.error);
      else if (ranges.value.length > 0) hours.set(index + 1, ranges.value);
    });
    if (hours.size === 0) fail(`${where}.horaires`, 'au moins un jour ouvert, sinon aucun créneau n’est proposé');

    const services: ServiceInput[] = [];
    const prestations = Array.isArray(b.prestations) ? b.prestations : [];
    if (prestations.length === 0) fail(`${where}.prestations`, 'au moins une, sinon les RDV ne sont pas ouverts');
    prestations.forEach((p, j) => {
      const here = `${where}.prestations[${j + 1}]`;
      const o = object(p, here, ['nom', 'duree', 'prix']);
      const checked = checkService(text(o.nom, `${here}.nom`, 40), text(o.duree, `${here}.duree`, 5), text(o.prix, `${here}.prix`, 10));
      if (!checked.ok) fail(here, checked.error);
      else if (services.some((other) => sameName(other.name, checked.value.name))) fail(here, 'deux prestations du même nom');
      else services.push(checked.value);
    });

    const supplements: ServiceInput[] = [];
    const extras = b.supplements ?? [];
    if (!Array.isArray(extras)) fail(`${where}.supplements`, 'doit être une liste');
    else {
      extras.forEach((p, j) => {
        const here = `${where}.supplements[${j + 1}]`;
        const o = object(p, here, ['nom', 'duree', 'prix']);
        const checked = checkSupplement(text(o.nom, `${here}.nom`, 40), text(o.duree, `${here}.duree`, 5), text(o.prix, `${here}.prix`, 10));
        if (!checked.ok) fail(here, checked.error);
        else if (supplements.some((other) => sameName(other.name, checked.value.name))) fail(here, 'deux suppléments du même nom');
        else supplements.push(checked.value);
      });
    }

    let profile: RenterProfile | null = null;
    if (status === 'loueur') {
      const checked = checkRenterProfile(profileForm(b, where));
      if (!checked.ok) fail(where, checked.error);
      else profile = checked.value;
    } else if (profileFields.some((key) => b[key] !== undefined)) {
      fail(where, 'paiement, tarifs et regleRetard : réservés à un loueur (sinon, dans « salon »)');
    }

    barbers.push({
      firstName,
      status,
      personalPhone: phone(b.telephonePerso, `${where}.telephonePerso`),
      number: number(b.numero, `${where}.numero`),
      hours,
      services,
      supplements,
      profile,
    });
  });

  let manager: InstallConfig['manager'] = null;
  if (root.gerant !== undefined) {
    const g = object(root.gerant, 'gerant', ['prenom', 'telephone', 'barber']);
    manager = {
      firstName: text(g.prenom, 'gerant.prenom', 20, true),
      phone: phone(g.telephone, 'gerant.telephone'),
      barber: text(g.barber, 'gerant.barber', 20) || null,
    };
    if (manager.barber) {
      const linked = barbers.find((b) => sameName(b.firstName, manager!.barber!));
      if (!linked) fail('gerant.barber', `« ${manager.barber} » n’est pas dans la liste des barbers`);
      else if (linked.status === 'loueur') fail('gerant.barber', 'un loueur ne peut pas être la fiche du gérant');
    }
  }

  const salonNumber = number(root.numeroSalon, 'numeroSalon');
  if (salonNumber && !barbers.some((b) => b.status !== 'loueur')) {
    fail('numeroSalon', 'aucun salarié ni apprenti : ce numéro ne pourrait proposer personne');
  }
  const ids = [salonNumber, ...barbers.map((b) => b.number)].filter((n) => n !== null).map((n) => n!.phoneNumberId);
  if (new Set(ids).size !== ids.length) fail('numéros', 'le même phoneNumberId est utilisé deux fois');

  if (errors.length > 0 || !salonProfile.ok) return { ok: false, errors };
  return { ok: true, config: { salon: { name, referral, profile: salonProfile.value }, salonNumber, manager, barbers } };
}
