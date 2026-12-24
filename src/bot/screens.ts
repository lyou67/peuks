/**
 * Les « écrans » du parcours : chaque fonction construit UN message WhatsApp (liste, boutons
 * ou texte) à partir des textes de fr.ts. Aucune base de données ici, aucun envoi.
 *
 * Chaque bouton / ligne porte un identifiant (renvoyé par Meta au clic) qui dit ce qu'il fait
 * et sur quoi : « p:<prestation> », « j:2026-12-19 », « h:<instant> »…
 */
import type { BookableDay } from '../agenda/slots.js';
import type { UpcomingAppointment } from '../agenda/appointments.js';
import { addDays } from '../agenda/time.js';
import { LATE_MINUTES_CHOICES, reportButtonId } from '../delays/client-late.js';
import { fr, heure, jourCourt, majuscule, MENU_BUTTONS } from '../messages/fr.js';
import { LIMITS } from '../whatsapp/limits.js';
import type { FreeContent, ListRow, ListSection } from '../whatsapp/payloads.js';

/** Préfixes des identifiants de boutons et de lignes. */
export const IDS = {
  reserver: MENU_BUTTONS[0].id,
  modifier: MENU_BUTTONS[1].id,
  annuler: MENU_BUTTONS[2].id,
  prestation: 'p:',
  pagePrestations: 'p_page:',
  autrePrestation: 'autre_presta',
  jour: 'j:',
  creneau: 'h:',
  pageCreneaux: 'h_page:',
  autreJour: 'autre_jour',
  oui: 'oui:',
  changer: 'changer',
  rdv: 'rdv:',
  annulerOui: 'annul_oui:',
  /** « Non, je garde » porte le même code que « Oui, j'annule » (pour savoir si c'est trop tard). */
  annulerNon: 'annul_non:',
  /** Ancien « Non, je garde », sans code (messages envoyés avant le 13/12/2026). */
  annulerNonAncien: 'annul_non',
  infos: 'infos',
  supprimerOui: 'sup_oui:',
  supprimerNon: 'sup_non',
  /** « ⏱️ Je suis en retard » : ligne du 1er message, seulement s'il a un RDV aujourd'hui. */
  retard: 'retard_client',
  // Liste d'attente : « a_plage:<jour>:<m|a|s> », « a_qui:<jour>:<plage>:<s|t> »
  attente: 'attente',
  attenteJour: 'a_jour:',
  attentePlage: 'a_plage:',
  attenteBarber: 'a_qui:',
  /** Liste d'attente pour ce barber seul : « a_jour_seul:<jour> » (depuis le report). */
  attenteSeul: 'a_jour_seul:',
  // Numéro du salon : « b:<barber> », « b_ok:<barber> » (comme d'habitude)
  barber: 'b:',
  memeBarber: 'b_ok:',
  autreBarber: 'b_autre',
  tousBarbers: 'b_tous',
  monRdv: 'mon_rdv',
  // Report : « r:<jour> », « rh:<barber>:<instant> », « rp:<jour>:<page> »
  jourReport: 'r:',
  creneauReport: 'rh:',
  pageReport: 'rp:',
} as const;

/** Une liste WhatsApp a au plus 10 lignes (doc Meta). */
const MAX_ROWS = LIMITS.list.maxRows;
/** Créneaux sur la 1re page : 8 + « Plus tard ▸ » + « Autre jour ». */
export const SLOTS_FIRST_PAGE = MAX_ROWS - 2;
/** Créneaux sur les pages suivantes : « ◂ Plus tôt » + 7 + « Plus tard ▸ » + « Autre jour ». */
export const SLOTS_NEXT_PAGES = MAX_ROWS - 3;

/** Premier créneau affiché sur une page. */
const slotsPageStart = (page: number) => (page === 0 ? 0 : SLOTS_FIRST_PAGE + (page - 1) * SLOTS_NEXT_PAGES);
/** Dernière page pour n créneaux. */
const slotsLastPage = (n: number) => (n <= SLOTS_FIRST_PAGE ? 0 : Math.ceil((n - SLOTS_FIRST_PAGE) / SLOTS_NEXT_PAGES));
/** Prestations par page quand il y en a trop : 9 + « Autres prestations ▸ ». */
const SERVICES_PER_PAGE = MAX_ROWS - 1;

export interface Screen {
  /** Clé enregistrée dans outbound_messages à la place du texte (RGPD). */
  key: string;
  content: FreeContent;
}

/** Phrase ajoutée en tête d'un message (« ce créneau vient d'être pris »…). */
export interface Prefix {
  tag: string;
  text: string;
}

export interface ServiceInfo {
  id: string;
  name: string;
  durationMinutes: number;
  priceCents: number;
  /** « Peu importe » : ce prix est le plus bas, les autres barbers sont plus chers. */
  fromPrice?: boolean;
}

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function body(prefix: Prefix | undefined, ...lines: (string | null | undefined | false)[]): string {
  return [prefix?.text, ...lines].filter((l): l is string => typeof l === 'string' && l.length > 0).join('\n');
}

const keyOf = (base: string, prefix?: Prefix) => (prefix ? `${base}+${prefix.tag}` : base);

function serviceRow(s: ServiceInfo): ListRow {
  return {
    id: `${IDS.prestation}${s.id}`,
    title: cut(s.name, LIMITS.list.rowTitle),
    description: (s.fromPrice ? fr.descriptionPrestationDes : fr.descriptionPrestation)(s.durationMinutes, s.priceCents),
  };
}

function upcomingLine(upcoming: UpcomingAppointment[]): string | null {
  if (upcoming.length === 0) return null;
  return upcoming.length === 1 ? fr.dejaUnRdv(upcoming[0]!.startsAt) : fr.dejaDesRdv(upcoming.length, upcoming[0]!.startsAt);
}

// ---------------------------------------------------------------------------
// Fiche du salon
// ---------------------------------------------------------------------------

export interface SalonProfile {
  name: string;
  address: string | null;
  accessInfo: string | null;
  paymentMethods: string | null;
  displayedPrices: string | null;
  childMinAge: number | null;
  latePolicy: string | null;
}

/** Fiche propre d'un barber loueur (réglée sur son écran). */
export type RenterOwnProfile = Pick<SalonProfile, 'paymentMethods' | 'displayedPrices' | 'childMinAge' | 'latePolicy'>;
export const EMPTY_RENTER_PROFILE: RenterOwnProfile = { paymentMethods: null, displayedPrices: null, childMinAge: null, latePolicy: null };

const filled = (v: string | null | undefined): string | null => {
  const t = v?.trim();
  return t ? t : null;
};

/**
 * Texte de la fiche du salon, seulement avec les champs remplis. null si rien à montrer (la ligne
 * « ℹ️ Infos du salon » n'apparaît alors pas). Aux clients d'un barber loueur (`renter` non nul),
 * seuls l'adresse et l'accès viennent du salon : prix, paiements et règles viennent de sa propre
 * fiche (CLAUDE.md §5).
 */
export function salonInfoText(salon: SalonProfile, renter: RenterOwnProfile | null): string | null {
  const own = renter ?? salon;
  const address = filled(salon.address);
  const access = filled(salon.accessInfo);
  const payment = filled(own.paymentMethods);
  const prices = filled(own.displayedPrices);
  const age = own.childMinAge;
  const late = filled(own.latePolicy);
  const lines = [
    address || access ? fr.fiche.adresse(address, access) : null,
    payment ? fr.fiche.paiement(payment) : null,
    prices ? fr.fiche.tarifs(prices) : null,
    age ? fr.fiche.ageEnfant(age) : null,
    late ? fr.fiche.retard(late) : null,
  ].filter((l): l is string => l !== null);
  if (lines.length === 0) return null;
  return [fr.fiche.titre(salon.name.trim()), ...lines].join('\n');
}

// ---------------------------------------------------------------------------
// 1er message
// ---------------------------------------------------------------------------

/**
 * Le 1er message. Si les prestations tiennent dans une liste (10 lignes, moins 2 pour
 * « Modifier » / « Annuler » quand le client a déjà un RDV, moins 1 pour « ℹ️ Infos du salon »),
 * elles y sont directement : un message de moins par RDV. Sinon, menu (boutons, ou petite liste
 * s'il y a plus de 3 choix) puis liste des prestations.
 *
 * `infoMode` : réponse au clic sur « ℹ️ Infos du salon ». Même menu, dans le même message, mais
 * la fiche remplace le « Salut ! » et la ligne Infos disparaît. Toujours une liste (ou un texte)
 * pour que la fiche ait la place (4096 caractères au lieu de 1024 pour un message à boutons).
 */
export function welcomeScreen(opts: {
  barberName: string;
  services: ServiceInfo[];
  upcoming: UpcomingAppointment[];
  withRgpd: boolean;
  /** Fiche du salon (null si vide : pas de ligne « ℹ️ Infos du salon »). */
  salonInfo: string | null;
  infoMode?: boolean;
  /** Il a un RDV aujourd'hui sans retard annoncé : ligne « ⏱️ Je suis en retard ». */
  lateRow?: boolean;
  /** Salutation du client (« Wesh »…). */
  greeting?: string | null;
  prefix?: Prefix;
}): Screen {
  const { barberName, services, upcoming, salonInfo, prefix } = opts;
  const lateButton = { id: IDS.retard, title: fr.ligneRetard };
  const lateRows: ListRow[] = opts.lateRow ? [lateButton] : [];
  const infoMode = opts.infoMode === true && salonInfo !== null;
  const withRgpd = opts.withRgpd && !infoMode;
  const infoRow = !infoMode && salonInfo !== null;
  const hasUpcoming = upcoming.length > 0;

  const rgpd = withRgpd ? `\n${fr.infoRgpd()}` : null;
  const key = (kind: string) => keyOf(`${infoMode ? 'fiche_salon' : 'accueil'}_${kind}${withRgpd ? '+info_rgpd' : ''}`, prefix);
  const intro = infoMode ? `${salonInfo}\n` : fr.bonjour(barberName, opts.greeting ?? undefined);
  const monRdvRows: ListRow[] = [
    ...lateRows,
    ...(hasUpcoming
      ? [
          { id: IDS.modifier, title: fr.ligneModifier },
          { id: IDS.annuler, title: fr.ligneAnnuler },
        ]
      : []),
  ];
  const infoRows: ListRow[] = infoRow ? [{ id: IDS.infos, title: fr.ligneInfos }] : [];
  const infoButton = { id: IDS.infos, title: fr.ligneInfos };
  const list = (sections: ListSection[], question: string): Screen => ({
    key: key('liste'),
    content: {
      type: 'list',
      body: body(prefix, intro, upcomingLine(upcoming), question, rgpd),
      buttonLabel: fr.boutonListeAccueil,
      sections,
    },
  });
  const buttons = (choices: { id: string; title: string }[]): Screen => ({
    key: key('boutons'),
    content: { type: 'buttons', body: body(prefix, intro, upcomingLine(upcoming), fr.tuVeuxFaireQuoi, rgpd), buttons: choices },
  });

  // Aucune prestation ouverte à la réservation.
  if (services.length === 0) {
    if (monRdvRows.length === 0) {
      return { key: key('texte'), content: { type: 'text', body: body(prefix, infoMode ? intro : null, fr.pasDePrestation(barberName), rgpd) } };
    }
    const choices = [...monRdvRows, ...infoRows];
    if (infoMode || choices.length > LIMITS.buttons.maxButtons) return list([{ rows: choices }], fr.tuVeuxFaireQuoi);
    return buttons([...lateRows, ...(hasUpcoming ? [MENU_BUTTONS[1], MENU_BUTTONS[2]] : []), ...(infoRow ? [infoButton] : [])]);
  }

  // Les prestations tiennent dans le 1er message.
  if (services.length <= MAX_ROWS - monRdvRows.length - infoRows.length) {
    const sections: ListSection[] = [{ title: fr.sectionPrestations, rows: services.map(serviceRow) }];
    if (monRdvRows.length > 0) sections.push({ title: fr.sectionMonRdv, rows: monRdvRows });
    if (infoRow) sections.push({ title: fr.sectionSalon, rows: infoRows });
    return list(sections, hasUpcoming ? fr.tuVeuxFaireQuoi : fr.choisisPrestationPourReserver);
  }

  // Trop de prestations : menu, puis liste des prestations (parcours en 2 messages).
  const menu = [MENU_BUTTONS[0], ...(opts.lateRow ? [lateButton] : []), ...(hasUpcoming ? [MENU_BUTTONS[1], MENU_BUTTONS[2]] : []), ...(infoRow ? [infoButton] : [])];
  if (infoMode || menu.length > LIMITS.buttons.maxButtons) {
    const rows: ListRow[] = [{ id: IDS.reserver, title: MENU_BUTTONS[0].title }, ...monRdvRows, ...infoRows];
    return list([{ rows }], fr.tuVeuxFaireQuoi);
  }
  return buttons(menu);
}

/** « T'as combien de retard ? » [5 min] [10 min] [15 min +] */
export function lateMinutesScreen(appt: { id: string; startsAt: Date }, rgpd: string | null = null): Screen {
  return {
    key: rgpd ? 'retard_client_combien+info_rgpd' : 'retard_client_combien',
    content: {
      type: 'buttons',
      body: [fr.retardClient.combien(appt.startsAt), rgpd].filter(Boolean).join('\n'),
      buttons: LATE_MINUTES_CHOICES.map((m) => ({ id: reportButtonId(appt.id, appt.startsAt, m), title: fr.retardClient.choix[m]! })),
    },
  };
}

export const lateTextScreen = (key: 'note' | 'dejaNote'): Screen => ({
  key: `retard_client_${key === 'note' ? 'note' : 'deja_note'}`,
  content: { type: 'text', body: fr.retardClient[key] },
});

// ---------------------------------------------------------------------------
// Prestations, jours, créneaux
// ---------------------------------------------------------------------------

/** Liste des prestations (parcours en 2 messages, ou « Autre prestation »). */
export function servicesScreen(services: ServiceInfo[], page: number, prefix?: Prefix): Screen & { page: number } {
  let rows: ListRow[];
  let shownPage = 0;
  if (services.length <= MAX_ROWS) {
    rows = services.map(serviceRow);
  } else {
    const lastPage = Math.ceil(services.length / SERVICES_PER_PAGE) - 1;
    shownPage = Math.min(Math.max(page, 0), lastPage);
    rows = services.slice(shownPage * SERVICES_PER_PAGE, (shownPage + 1) * SERVICES_PER_PAGE).map(serviceRow);
    if (shownPage < lastPage) rows.push({ id: `${IDS.pagePrestations}${shownPage + 1}`, title: fr.autresPrestations });
  }
  return {
    key: keyOf('liste_prestations', prefix),
    page: shownPage,
    content: { type: 'list', body: body(prefix, fr.choisisPrestation), buttonLabel: fr.boutonListePrestations, sections: [{ rows }] },
  };
}

/** Liste des jours avec de la place (+ « Autre prestation »). */
export function daysScreen(opts: {
  service: ServiceInfo;
  days: BookableDay[];
  today: string;
  /** En modification : le RDV qu'on déplace. */
  modifying?: UpcomingAppointment | null;
  /** Il y a au moins un jour complet : on propose la liste d'attente. */
  waitlist?: boolean;
  /** Jours où ce barber est complet et où un collègue a de la place. */
  referralDays?: { date: string; complet: string; collegues: string[] }[];
  prefix?: Prefix;
}): Screen {
  const { service, days, today, modifying, prefix } = opts;
  const referralDays = opts.referralDays ?? [];
  const waitlist = opts.waitlist === true && !modifying;
  const current = modifying ? fr.rdvActuel(modifying.startsAt) : null;

  if (days.length === 0 && referralDays.length === 0) {
    return {
      key: keyOf('aucun_jour', prefix),
      content: {
        type: 'buttons',
        body: body(prefix, current, fr.aucunJour(service.name)),
        buttons: [
          ...(waitlist ? [{ id: IDS.attente, title: fr.boutonAttente }] : []),
          { id: IDS.autrePrestation, title: fr.autrePrestation },
        ],
      },
    };
  }

  const tomorrow = addDays(today, 1);
  const title = (date: string) => cut(majuscule(jourCourt(date)), LIMITS.list.rowTitle);
  const dated = [
    ...days.map((d) => ({
      date: d.date,
      row: {
        id: `${IDS.jour}${d.date}`,
        title: title(d.date),
        description: fr.descriptionJour(
          d.slots.length,
          d.slots[0]!,
          d.date === today ? fr.aujourdhui : d.date === tomorrow ? fr.demain : null,
        ),
      },
    })),
    ...referralDays.map((d) => ({
      date: d.date,
      row: {
        id: `${IDS.jourReport}${d.date}`,
        title: title(d.date),
        description: cut(fr.report.jourComplet(d.complet, d.collegues), LIMITS.list.rowDescription),
      },
    })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  // Une liste a 10 lignes : on garde les jours les plus proches.
  const rows: ListRow[] = dated.slice(0, MAX_ROWS - 1 - (waitlist ? 1 : 0)).map((d) => d.row);
  if (waitlist) rows.push({ id: IDS.attente, title: fr.ligneAttente, description: fr.descriptionAttente });
  rows.push({ id: IDS.autrePrestation, title: fr.autrePrestation });

  return {
    key: keyOf('liste_jours', prefix),
    content: {
      type: 'list',
      body: body(prefix, current, modifying ? fr.choisisNouveauJour(service.name) : fr.choisisJour(service.name)),
      buttonLabel: fr.boutonListeJours,
      sections: [{ rows }],
    },
  };
}

// ---------------------------------------------------------------------------
// Liste d'attente
// ---------------------------------------------------------------------------

/** Jours complets (au plus 9) : le client choisit celui pour lequel il veut être prévenu. */
export function waitlistDaysScreen(service: ServiceInfo, fullDays: string[], prefix?: Prefix): Screen {
  const rows: ListRow[] = fullDays.slice(0, MAX_ROWS - 1).map((d) => ({
    id: `${IDS.attenteJour}${d}`,
    title: cut(majuscule(jourCourt(d)), LIMITS.list.rowTitle),
    description: fr.descriptionJourPlein,
  }));
  rows.push({ id: IDS.autreJour, title: fr.autreJour });
  return {
    key: keyOf('attente_jours', prefix),
    content: {
      type: 'list',
      body: body(prefix, fr.attenteJours(service.name)),
      buttonLabel: fr.boutonListeJoursPleins,
      sections: [{ rows }],
    },
  };
}

/** Matin / après-midi / soir, en trois boutons. */
export function waitlistPlageScreen(date: string, onlyThisBarber = false): Screen {
  return {
    key: 'attente_plage',
    content: {
      type: 'buttons',
      body: fr.attentePlage(date),
      buttons: (['m', 'a', 's'] as const).map((k) => ({
        id: onlyThisBarber ? `${IDS.attenteBarber}${date}:${k}:s` : `${IDS.attentePlage}${date}:${k}`,
        title: fr.plages[k],
      })),
    },
  };
}

/** Seulement ce barber, ou n'importe quel barber du salon (si le report est activé). */
export function waitlistBarberScreen(date: string, plage: string, barberName: string): Screen {
  return {
    key: 'attente_barber',
    content: {
      type: 'buttons',
      body: fr.attenteBarber(barberName),
      buttons: [
        { id: `${IDS.attenteBarber}${date}:${plage}:s`, title: fr.seulement(barberName) },
        { id: `${IDS.attenteBarber}${date}:${plage}:t`, title: fr.peuImporte },
      ],
    },
  };
}

export function waitlistDoneScreen(text: string): Screen {
  return { key: 'attente_notee', content: { type: 'text', body: text } };
}

export const offerLostScreen = (): Screen => ({ key: 'offre_deja_prise', content: { type: 'text', body: fr.offreDejaPrise } });
export const offerExpiredScreen = (): Screen => ({ key: 'offre_expiree', content: { type: 'text', body: fr.offreExpiree } });

/**
 * Créneaux d'un jour. D'abord la sélection (`suggested`) puis « Toutes les heures » ; ensuite toutes les
 * heures par pages : « ◂ Plus tôt » (pages suivantes), heures, « Plus tard ▸ », « Autre jour ».
 */
export function slotsScreen(opts: {
  service: ServiceInfo;
  date: string;
  slots: Date[];
  /** La première liste (suggestSlots). Absente, ou aussi longue que `slots` : pas de sélection. */
  suggested?: Date[];
  page: number;
  /** « Peu importe » : « avec Yanis · 20 € » sous chaque heure. */
  describe?: (start: Date) => string;
  prefix?: Prefix;
}): Screen & { page: number } {
  const { service, date, slots, describe, prefix } = opts;
  const short = opts.suggested && opts.suggested.length < slots.length ? opts.suggested : null;
  // Avec une sélection, elle est la page 0 et les pages de toutes les heures commencent à 1.
  const offset = short ? 1 : 0;
  const lastPage = offset + slotsLastPage(slots.length);
  const page = Math.min(Math.max(opts.page, 0), lastPage);
  const slotRow = (s: Date) => ({
    id: `${IDS.creneau}${s.toISOString()}`,
    title: heure(s),
    ...(describe ? { description: cut(describe(s), LIMITS.list.rowDescription) } : {}),
  });

  const rows: ListRow[] = [];
  if (short && page === 0) {
    rows.push(...short.map(slotRow));
    rows.push({ id: `${IDS.pageCreneaux}1`, title: fr.toutesLesHeures, description: fr.deA(slots[0]!, slots.at(-1)!) });
  } else {
    const index = page - offset;
    const start = slotsPageStart(index);
    const shown = slots.slice(start, start + (index === 0 ? SLOTS_FIRST_PAGE : SLOTS_NEXT_PAGES));
    if (index > 0) {
      rows.push({ id: `${IDS.pageCreneaux}${page - 1}`, title: fr.plusTot, description: fr.avant(shown[0]!) });
    }
    rows.push(...shown.map(slotRow));
    if (page < lastPage) {
      rows.push({ id: `${IDS.pageCreneaux}${page + 1}`, title: fr.plusTard, description: fr.apres(shown.at(-1)!) });
    }
  }
  rows.push({ id: IDS.autreJour, title: fr.autreJour });

  return {
    key: keyOf('liste_creneaux', prefix),
    page,
    content: {
      type: 'list',
      body: body(prefix, fr.choisisHeure(date, service.name)),
      buttonLabel: fr.boutonListeHeures,
      sections: [{ rows }],
    },
  };
}

// ---------------------------------------------------------------------------
// Récap, confirmation
// ---------------------------------------------------------------------------

/** Récap [Oui] [Changer]. Le bouton « Oui » porte le code unique de ce récap. */
export function recapScreen(opts: {
  start: Date;
  service: ServiceInfo;
  token: string;
  oldStart?: Date | null;
  /** Numéro de salon ou report : le récap dit avec qui, et à quel prix. */
  barberName?: string | null;
  prefix?: Prefix;
}): Screen {
  const { start, service, token, oldStart, barberName, prefix } = opts;
  return {
    key: keyOf(oldStart ? 'recap_modif' : 'recap', prefix),
    content: {
      type: 'buttons',
      body: body(
        prefix,
        oldStart
          ? fr.recapModif(start, oldStart, service.name)
          : barberName
            ? fr.recapAvec(start, barberName, service.name, service.priceCents)
            : fr.recap(start, service.name),
      ),
      buttons: [
        { id: `${IDS.oui}${token}`, title: fr.oui },
        { id: IDS.changer, title: fr.changer },
      ],
    },
  };
}

/** « C'est calé ✅ » : jour, date, heure, prestation, prix, adresse, et comment modifier. */
export function confirmationScreen(opts: {
  kind: 'cree' | 'modifie';
  barberName: string;
  start: Date;
  serviceName: string;
  priceCents: number;
  salonName: string;
  address: string | null;
  /** Lien d'avis Google : ajoute le PS en dernière ligne (décidé par le parcours). */
  reviewUrl?: string | null;
  /** Page publique du RDV : ajoute « Voir si <barber> a du retard ». */
  delayUrl?: string | null;
  /** Remplace « Pour modifier ou annuler, écris-moi ici. » (RDV pris chez un collègue). */
  manageLine?: string | null;
}): Screen {
  const o = opts;
  const ps = o.reviewUrl ? ['', fr.psAvis(o.reviewUrl)] : [];
  return {
    key: `${o.kind === 'cree' ? 'confirmation_rdv' : 'confirmation_modif'}${ps.length > 0 ? '+ps_avis' : ''}`,
    content: {
      type: 'text',
      body: [
        o.kind === 'cree' ? fr.cale(o.barberName) : fr.change(o.barberName),
        fr.ligneQuand(o.start),
        fr.lignePrestation(o.serviceName, o.priceCents),
        fr.ligneAdresse(o.salonName, o.address),
        ...(o.delayUrl ? [fr.ligneSuiviRetard(o.barberName, o.delayUrl)] : []),
        '',
        o.manageLine ?? fr.pourModifier,
        ...ps,
      ].join('\n'),
    },
  };
}

// ---------------------------------------------------------------------------
// Modifier / annuler
// ---------------------------------------------------------------------------

/** Liste des RDV à venir du client (au plus 10, les plus proches). */
export function chooseAppointmentScreen(
  upcoming: UpcomingAppointment[],
  intent: 'modifier' | 'annuler',
  prefix?: Prefix,
  /** Des RDV chez plusieurs barbers : on écrit avec qui. */
  withBarber = false,
): Screen {
  const rows: ListRow[] = upcoming.slice(0, MAX_ROWS).map((a) => {
    const description = [a.serviceName, withBarber ? a.barberName : null].filter(Boolean).join(' · ');
    return {
      id: `${IDS.rdv}${a.id}`,
      title: cut(fr.ligneRdv(a.startsAt), LIMITS.list.rowTitle),
      ...(description ? { description: cut(description, LIMITS.list.rowDescription) } : {}),
    };
  });
  return {
    key: keyOf(intent === 'modifier' ? 'choix_rdv_modifier' : 'choix_rdv_annuler', prefix),
    content: {
      type: 'list',
      body: body(prefix, intent === 'modifier' ? fr.quelRdvModifier : fr.quelRdvAnnuler),
      buttonLabel: fr.boutonListeRdv,
      sections: [{ rows }],
    },
  };
}

/** « Tu annules ton RDV de samedi 19 déc. à 14h (coupe) ? » [Oui, j'annule] [Non, je garde] */
export function confirmCancelScreen(appt: UpcomingAppointment, token: string, prefix?: Prefix): Screen {
  return {
    key: keyOf('confirmation_annulation', prefix),
    content: {
      type: 'buttons',
      body: body(prefix, fr.confirmerAnnulation(appt.startsAt, appt.serviceName)),
      buttons: [
        { id: `${IDS.annulerOui}${token}`, title: fr.ouiAnnuler },
        { id: `${IDS.annulerNon}${token}`, title: fr.nonGarder },
      ],
    },
  };
}

export function eraseConfirmScreen(token: string): Screen {
  return {
    key: 'suppression_confirmation',
    content: {
      type: 'buttons',
      body: fr.suppression.question,
      buttons: [
        { id: `${IDS.supprimerOui}${token}`, title: fr.suppression.oui },
        { id: IDS.supprimerNon, title: fr.suppression.non },
      ],
    },
  };
}

export function cancelledScreen(appt: { startsAt: Date }): Screen {
  return { key: 'annulation_faite', content: { type: 'text', body: fr.annule(appt.startsAt) } };
}

export function capScreen(barberName: string): Screen {
  return { key: 'plafond_messages', content: { type: 'text', body: fr.plafond(barberName) } };
}

// ---------------------------------------------------------------------------
// Numéro du salon : « Avec qui ? »
// ---------------------------------------------------------------------------

export interface BarberChoice {
  id: string;
  name: string;
  absent: boolean;
}

const RGPD = (withRgpd: boolean) => (withRgpd ? `\n${fr.infoRgpd()}` : null);
const rgpdKey = (base: string, withRgpd: boolean) => (withRgpd ? `${base}+info_rgpd` : base);

/** « Avec Luffy comme d'habitude ? » [Oui] [Autre barber] (+ « Mon RDV » ou « Infos du salon »). */
export function usualBarberScreen(opts: {
  intro: string;
  usual: BarberChoice;
  upcoming: UpcomingAppointment[];
  hasSalonInfo: boolean;
  withRgpd: boolean;
  prefix?: Prefix;
}): Screen {
  const { intro, usual, upcoming, prefix } = opts;
  const third =
    upcoming.length > 0
      ? { id: IDS.monRdv, title: fr.equipe.monRdv }
      : opts.hasSalonInfo
        ? { id: IDS.infos, title: fr.ligneInfos }
        : null;
  return {
    key: keyOf(rgpdKey('accueil_habitue', opts.withRgpd), prefix),
    content: {
      type: 'buttons',
      body: body(prefix, intro, upcomingLine(upcoming), fr.equipe.commeDHabitude(usual.name, usual.absent), RGPD(opts.withRgpd)),
      buttons: [
        { id: `${IDS.memeBarber}${usual.id}`, title: fr.oui },
        { id: IDS.autreBarber, title: fr.equipe.autreBarber },
        ...(third ? [third] : []),
      ],
    },
  };
}

/** La liste des barbers + « Peu importe », avec « Mon RDV » et la fiche en dessous. */
export function barberListScreen(opts: {
  intro: string;
  barbers: BarberChoice[];
  upcoming: UpcomingAppointment[];
  lateRow: boolean;
  infoRow: boolean;
  withRgpd: boolean;
  prefix?: Prefix;
}): Screen {
  const { intro, barbers, upcoming, prefix } = opts;
  const mine: ListRow[] = [
    ...(opts.lateRow ? [{ id: IDS.retard, title: fr.ligneRetard }] : []),
    ...(upcoming.length > 0
      ? [
          { id: IDS.modifier, title: fr.ligneModifier },
          { id: IDS.annuler, title: fr.ligneAnnuler },
        ]
      : []),
  ];
  const info: ListRow[] = opts.infoRow ? [{ id: IDS.infos, title: fr.ligneInfos }] : [];
  const rows: ListRow[] = barbers.slice(0, MAX_ROWS - 1 - mine.length - info.length).map((b) => ({
    id: `${IDS.barber}${b.id}`,
    title: cut(b.name, LIMITS.list.rowTitle),
    ...(b.absent ? { description: fr.equipe.absent } : {}),
  }));
  rows.push({ id: IDS.tousBarbers, title: fr.peuImporte, description: fr.equipe.peuImporteDescription });
  const sections: ListSection[] = [{ title: fr.equipe.section, rows }];
  if (mine.length > 0) sections.push({ title: fr.sectionMonRdv, rows: mine });
  if (info.length > 0) sections.push({ title: fr.sectionSalon, rows: info });
  return {
    key: keyOf(rgpdKey('accueil_equipe', opts.withRgpd), prefix),
    content: {
      type: 'list',
      body: body(prefix, intro, upcomingLine(upcoming), fr.equipe.avecQui, RGPD(opts.withRgpd)),
      buttonLabel: fr.equipe.boutonListe,
      sections,
    },
  };
}

/** « Mon RDV » (habitué) : modifier, annuler, et le reste. */
export function myAppointmentScreen(opts: { upcoming: UpcomingAppointment[]; lateRow: boolean; infoRow: boolean }): Screen {
  const rows: ListRow[] = [
    ...(opts.lateRow ? [{ id: IDS.retard, title: fr.ligneRetard }] : []),
    { id: IDS.modifier, title: fr.ligneModifier },
    { id: IDS.annuler, title: fr.ligneAnnuler },
    ...(opts.infoRow ? [{ id: IDS.infos, title: fr.ligneInfos }] : []),
  ];
  return {
    key: 'mon_rdv',
    content: {
      type: 'list',
      body: body(undefined, upcomingLine(opts.upcoming), fr.equipe.quoiMonRdv),
      buttonLabel: fr.equipe.boutonListe,
      sections: [{ rows }],
    },
  };
}

// ---------------------------------------------------------------------------
// Report vers un collègue
// ---------------------------------------------------------------------------

/** Heures par collègue et par page : 6 s'il est seul, 3 chacun s'ils sont deux. */
export const referralPageSize = (colleagues: number) => (colleagues === 1 ? 6 : 3);

/** Les créneaux des collègues ce jour-là, puis « Préviens-moi » et « Autre jour ». */
export function referralScreen(opts: {
  date: string;
  fullBarberName: string;
  /** `suggested` : la sélection de chacun, montrée en premier (voir slotsScreen). */
  colleagues: { id: string; name: string; priceCents: number; slots: Date[]; suggested?: Date[] }[];
  page: number;
  prefix?: Prefix;
}): Screen & { page: number } {
  const { date, fullBarberName, colleagues, prefix } = opts;
  const size = referralPageSize(colleagues.length);
  const short = colleagues.some((c) => c.suggested && c.suggested.length < c.slots.length);
  const offset = short ? 1 : 0;
  const lastPage = offset + Math.max(0, ...colleagues.map((c) => Math.ceil(c.slots.length / size) - 1));
  const page = Math.min(Math.max(opts.page, 0), lastPage);

  const sections: ListSection[] = colleagues
    .map((c) => ({
      title: cut(fr.report.section(c.name, c.priceCents), LIMITS.list.sectionTitle),
      rows: (short && page === 0 ? (c.suggested ?? c.slots.slice(0, size)) : c.slots.slice((page - offset) * size, (page - offset + 1) * size)).map((s) => ({
        id: `${IDS.creneauReport}${c.id}:${s.toISOString()}`,
        title: heure(s),
        description: cut(fr.report.avecPrix(c.name, c.priceCents), LIMITS.list.rowDescription),
      })),
    }))
    .filter((section) => section.rows.length > 0);

  sections.push({
    title: fr.report.sinon,
    rows: [
      ...(page > offset ? [{ id: `${IDS.pageReport}${date}:${page - 1}`, title: fr.plusTot }] : []),
      ...(page < lastPage ? [{ id: `${IDS.pageReport}${date}:${page + 1}`, title: short && page === 0 ? fr.toutesLesHeures : fr.plusTard }] : []),
      { id: `${IDS.attenteSeul}${date}`, title: fr.report.prevenir, description: cut(fr.report.prevenirDescription(fullBarberName, date), LIMITS.list.rowDescription) },
      { id: IDS.autreJour, title: fr.autreJour },
    ],
  });

  return {
    key: keyOf('report_creneaux', prefix),
    page,
    content: {
      type: 'list',
      body: body(prefix, fr.report.intro(fullBarberName, date, colleagues.map((c) => c.name))),
      buttonLabel: fr.boutonListeHeures,
      sections,
    },
  };
}

/** Le collègue a son propre numéro : un bouton qui ouvre sa conversation, message pré-rempli. */
export function referralLinkScreen(opts: { barberName: string; start: Date; url: string }): Screen {
  return {
    key: 'report_lien',
    content: {
      type: 'cta_url',
      body: fr.report.lien(opts.barberName, opts.start),
      buttonLabel: fr.report.boutonLien(opts.barberName),
      url: opts.url,
    },
  };
}
