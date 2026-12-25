/**
 * Le formulaire de réservation : ce que Meta affiche (FORM_JSON) et les données de chaque écran.
 * Rien ici ne lit la base ni ne sait d'où viennent les créneaux : on donne, il met en forme.
 *
 *   ACCUEIL (« Comme d'habitude ? », ou ses RDV) → RESERVER (barber, prestation, suppléments)
 *      │  └──────────────→ HORAIRE (jour, heure) ←──┘ → RECAP
 *      ├→ ANNULER                   └ jour complet → ATTENTE (ou un collègue)
 *      └→ RETARD
 * Le formulaire peut s'ouvrir sur n'importe lequel de ces écrans, déjà rempli.
 *
 * Limites de Meta qui expliquent les détours ci-dessous :
 * - les boutons courts (ChipsSelector) vont de 2 à 20 choix, et permettent plusieurs choix : chaque
 *   appui passe par le serveur, qui renvoie l'écran avec un seul choix. (`update_data`, sans serveur,
 *   n'efface pas les autres choix : essayé le 25/12/2026.)
 * - Meta écrit « (facultatif) » à côté de Matin, Après-midi et Soir. Rendre les blocs obligatoires
 *   est pire : « Entrez Soir » en rouge, et « Continuer » bloqué tant que chaque bloc n'a pas une heure ;
 * - un choix grisé n'est plus cliquable : un jour complet s'écrit « Lun. 11 · complet » ;
 * - un texte vide est refusé : un élément absent est caché, avec un texte bouche-trou.
 */
import { parisParts } from '../agenda/time.js';
import { LATE_MINUTES_CHOICES } from '../delays/client-late.js';
import { duree, fr, heure, prix } from '../messages/fr.js';
import { BANNER_RATIO } from './banner.js';
import type { FlowScreen } from './endpoint.js';

const t = fr.formulaire;

/** Heures montrées au départ, avant « Toutes les heures ». */
export const FIRST_HOURS = 10;
/** En dessous, on le dit : « Plus que 2 places ». Au-dessus, jamais de nombre. */
export const FEW_PLACES = 3;
const CHIPS_MIN = 2;
export const CHIPS_MAX = 20;
/** Blocs d'heures prévus dans l'écran (matin, après-midi, soir, et leur suite s'il y a trop d'heures). */
const HOUR_GROUPS = 6;
const GROUPS = Array.from({ length: HOUR_GROUPS }, (_, i) => i + 1);
export const MORE_DAYS = 'plus';
/** « Peu importe » dans la liste des barbers. */
export const ANY_BARBER = 'tous';
/** Collègues proposés quand un barber est complet (MAX_COLLEAGUES). */
const COLLEAGUES = [1, 2];
/** Un choix de liste : 30 caractères au plus ; un lien : 25. */
const TITLE_MAX = 30;
const LINK_MAX = 25;
const cut = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);
/** 20 choix au plus dans une liste à cocher. */
const LIST_MAX = 20;

// ---------------------------------------------------------------------------
// Ce que Meta affiche
// ---------------------------------------------------------------------------

const text = (example: string) => ({ type: 'string', __example__: example });
const bool = (example: boolean) => ({ type: 'boolean', __example__: example });
const ids = (example: string[]) => ({ type: 'array', items: { type: 'string' }, __example__: example });
const S = { type: 'string' };
const list = (properties: object, example: object[]) => ({ type: 'array', items: { type: 'object', properties }, __example__: example });

const banner = {
  type: 'Image',
  src: '${data.banniere}',
  'alt-text': '${data.salon}',
  // « contain » : jamais coupée, quelle que soit la largeur du téléphone.
  'scale-type': 'contain',
  height: 70,
  'aspect-ratio': BANNER_RATIO,
};
const footer = (label: string, payload: object) => ({
  type: 'Footer',
  label,
  'on-click-action': { name: 'data_exchange', payload },
});
/** 1 pixel transparent, pour l'aperçu de Meta. */
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const EXAMPLE_DAYS = [
  { id: '2026-12-29', title: 'Demain' },
  { id: '2026-12-30', title: 'Mer. 30' },
];
const EXAMPLE_HOURS = [
  { id: '14:00', title: '14h' },
  { id: '15:00', title: '15h' },
];

export const FORM_JSON = {
  version: '7.3',
  data_api_version: '3.0',
  routing_model: {
    ACCUEIL: ['RESERVER', 'HORAIRE', 'ANNULER', 'RETARD'],
    RESERVER: ['HORAIRE'],
    HORAIRE: ['RECAP', 'ATTENTE'],
    RECAP: [],
    ATTENTE: [],
    ANNULER: [],
    RETARD: [],
  },
  screens: [
    {
      id: 'ACCUEIL',
      title: t.titreReserver,
      data: {
        salon: text('Chez Yanis'),
        banniere: text(PIXEL),
        question: text(t.commeDHabitude),
        choix: list({ id: S, title: S, description: S }, [{ id: 'habitude', title: t.oui, description: 'Dégradé avec Karim' }]),
        premier: text('habitude'),
      },
      layout: {
        type: 'SingleColumnLayout',
        children: [
          banner,
          {
            type: 'RadioButtonsGroup',
            name: 'choix',
            label: '${data.question}',
            required: true,
            'data-source': '${data.choix}',
            'init-value': '${data.premier}',
          },
          footer(t.continuer, { etape: 'accueil', choix: '${form.choix}' }),
        ],
      },
    },
    {
      id: 'RESERVER',
      title: t.titreReserver,
      data: {
        salon: text('Chez Yanis'),
        banniere: text(PIXEL),
        plusieurs_barbers: bool(true),
        barbers: list({ id: S, title: S, description: S }, [{ id: 'karim', title: 'Karim', description: 'Dès 16h aujourd’hui' }]),
        barber: text('karim'),
        prestations: list({ id: S, title: S, description: S, metadata: S }, [{ id: 'd', title: 'Dégradé', description: '30 min', metadata: '20 €' }]),
        prestation: text('d'),
        a_supplements: bool(false),
        supplements: list({ id: S, title: S, description: S }, [{ id: 'c', title: 'Contours', description: '+ 10 min · + 5 €' }]),
        supplements_choisis: ids([]),
      },
      layout: {
        type: 'SingleColumnLayout',
        children: [
          banner,
          {
            type: 'RadioButtonsGroup',
            name: 'barber',
            label: t.avecQui,
            required: '${data.plusieurs_barbers}',
            visible: '${data.plusieurs_barbers}',
            'data-source': '${data.barbers}',
            'init-value': '${data.barber}',
            'on-select-action': { name: 'data_exchange', payload: { etape: 'barber', barber: '${form.barber}', prestation: '${form.prestation}' } },
          },
          {
            type: 'RadioButtonsGroup',
            name: 'prestation',
            label: t.quoi,
            required: true,
            'data-source': '${data.prestations}',
            'init-value': '${data.prestation}',
          },
          {
            type: 'CheckboxGroup',
            name: 'supplements',
            label: t.supplements,
            required: false,
            visible: '${data.a_supplements}',
            'data-source': '${data.supplements}',
            'init-value': '${data.supplements_choisis}',
          },
          footer(t.continuer, {
            etape: 'prestation',
            barber: '${form.barber}',
            prestation: '${form.prestation}',
            supplements: '${form.supplements}',
          }),
        ],
      },
    },
    {
      id: 'HORAIRE',
      title: t.titreHoraire,
      data: {
        jours: list({ id: S, title: S }, EXAMPLE_DAYS),
        jour: ids(['2026-12-29']),
        a_note: bool(true),
        note: text('Demain : plus que 2 places'),
        toutes_visible: bool(true),
        une_seule: bool(false),
        seule: list({ id: S, title: S }, [{ id: '14:00', title: '14h' }]),
        ...Object.fromEntries(
          GROUPS.flatMap((g) => [
            [`bloc${g}`, bool(g === 1)],
            [`titre${g}`, text('Après-midi')],
            [`heures${g}`, list({ id: S, title: S }, EXAMPLE_HOURS)],
            [`choix${g}`, ids([])],
          ]),
        ),
      },
      layout: {
        type: 'SingleColumnLayout',
        children: [
          {
            type: 'ChipsSelector',
            name: 'jour',
            label: t.quelJour,
            required: true,
            'data-source': '${data.jours}',
            'init-value': '${data.jour}',
            'on-select-action': { name: 'data_exchange', payload: { etape: 'jour', jour: '${form.jour}' } },
          },
          { type: 'TextCaption', text: '${data.note}', visible: '${data.a_note}' },
          { type: 'TextBody', text: t.quelleHeure, 'font-weight': 'bold' },
          {
            type: 'RadioButtonsGroup',
            name: 'seule',
            label: t.derniereHeure,
            required: false,
            visible: '${data.une_seule}',
            'data-source': '${data.seule}',
          },
          ...GROUPS.map((g) => ({
            type: 'ChipsSelector',
            name: `heure${g}`,
            label: `\${data.titre${g}}`,
            required: false,
            visible: `\${data.bloc${g}}`,
            'data-source': `\${data.heures${g}}`,
            'init-value': `\${data.choix${g}}`,
            'on-select-action': { name: 'data_exchange', payload: { etape: 'choix', heures: `\${form.heure${g}}` } },
          })),
          {
            type: 'EmbeddedLink',
            text: t.toutesLesHeures,
            visible: '${data.toutes_visible}',
            'on-click-action': { name: 'data_exchange', payload: { etape: 'toutes' } },
          },
          footer(t.continuer, {
            etape: 'heure',
            jour: '${form.jour}',
            seule: '${form.seule}',
            ...Object.fromEntries(GROUPS.map((g) => [`heure${g}`, `\${form.heure${g}}`])),
          }),
        ],
      },
    },
    {
      id: 'RECAP',
      title: t.titreRecap,
      terminal: true,
      data: { recap: text('## Samedi 9 janvier') },
      layout: {
        type: 'SingleColumnLayout',
        children: [{ type: 'RichText', text: '${data.recap}' }, footer(t.confirmer, { etape: 'confirmer' })],
      },
    },
    {
      id: 'ATTENTE',
      title: t.titreAttente,
      terminal: true,
      refresh_on_back: true,
      data: {
        complet: text('Karim est complet lundi 11 janv.'),
        ...Object.fromEntries(
          COLLEAGUES.flatMap((n) => [
            [`a_collegue${n}`, bool(n === 1)],
            [`collegue${n}`, text('yanis')],
            [`lien_collegue${n}`, text('Voir avec Yanis')],
          ]),
        ),
        a_tous: bool(false),
      },
      layout: {
        type: 'SingleColumnLayout',
        children: [
          { type: 'TextHeading', text: '${data.complet}' },
          { type: 'TextBody', text: t.collegueDispo, visible: '${data.a_collegue1}' },
          ...COLLEAGUES.map((n) => ({
            type: 'EmbeddedLink',
            text: `\${data.lien_collegue${n}}`,
            visible: `\${data.a_collegue${n}}`,
            'on-click-action': { name: 'data_exchange', payload: { etape: 'collegue', barber: `\${data.collegue${n}}` } },
          })),
          { type: 'TextBody', text: t.attenteExplication },
          {
            type: 'RadioButtonsGroup',
            name: 'plage',
            label: t.quelMoment,
            required: true,
            'data-source': Object.entries(t.plages).map(([id, title]) => ({ id, title })),
          },
          { type: 'OptIn', name: 'tous', label: t.nImporteQui, required: false, visible: '${data.a_tous}' },
          footer(t.prevenir, { etape: 'attente', plage: '${form.plage}', tous: '${form.tous}' }),
        ],
      },
    },
    {
      id: 'ANNULER',
      title: t.titreAnnuler,
      terminal: true,
      data: { rdv: text('Samedi 9 janv. à 14h, dégradé avec Karim') },
      layout: {
        type: 'SingleColumnLayout',
        children: [
          { type: 'TextHeading', text: t.annulerCeRdv },
          { type: 'TextBody', text: '${data.rdv}' },
          { type: 'TextCaption', text: t.annulerSinon },
          footer(t.ouiAnnuler, { etape: 'annuler' }),
        ],
      },
    },
    {
      id: 'RETARD',
      title: t.titreRetard,
      terminal: true,
      data: { rdv: text('Pour ton RDV de 14h, t’as combien de retard ?') },
      layout: {
        type: 'SingleColumnLayout',
        children: [
          { type: 'TextBody', text: '${data.rdv}', 'font-weight': 'bold' },
          {
            type: 'RadioButtonsGroup',
            name: 'minutes',
            label: t.combien,
            required: true,
            'data-source': LATE_MINUTES_CHOICES.map((m) => ({ id: String(m), title: fr.retardClient.choix[m]! })),
          },
          footer(t.prevenirBarber, { etape: 'retard', minutes: '${form.minutes}' }),
        ],
      },
    },
  ],
};

// ---------------------------------------------------------------------------
// Les données de chaque écran
// ---------------------------------------------------------------------------

/** Message passager en bas de l'écran (« ce créneau vient d'être pris »). */
export const withError = (screen: FlowScreen, error: string | undefined): FlowScreen =>
  error ? { ...screen, data: { ...screen.data, error_message: error } } : screen;

export interface AccueilInput {
  salon: string;
  banner: string;
  question: string;
  choices: { id: string; title: string; description: string }[];
}

export const accueilScreen = (i: AccueilInput): FlowScreen => ({
  screen: 'ACCUEIL',
  data: {
    salon: i.salon,
    banniere: i.banner,
    question: i.question,
    choix: i.choices.slice(0, LIST_MAX).map((c) => ({ ...c, title: cut(c.title, TITLE_MAX) })),
    premier: i.choices[0]!.id,
  },
});

export interface FormChoice {
  id: string;
  name: string;
}
export interface FormBarber extends FormChoice {
  /** Son premier créneau libre, `null` s'il est complet. */
  next: Date | null;
}
export interface FormService extends FormChoice {
  minutes: number;
  cents: number;
  /** « Peu importe » : c'est le prix le plus bas. */
  fromPrice?: boolean | undefined;
}

export interface ReserverInput {
  salon: string;
  banner: string;
  today: string;
  barbers: FormBarber[];
  barberId: string;
  services: FormService[];
  serviceId?: string | undefined;
  supplements: FormService[];
  supplementIds?: string[];
}

export function reserverScreen(i: ReserverInput): FlowScreen {
  return {
    screen: 'RESERVER',
    data: {
      salon: i.salon,
      banniere: i.banner,
      plusieurs_barbers: i.barbers.length > 1,
      barbers: i.barbers.slice(0, LIST_MAX).map((b) => ({ id: b.id, title: cut(b.name, TITLE_MAX), description: t.des(b.next, i.today) })),
      barber: i.barberId,
      prestations: i.services.slice(0, LIST_MAX).map((s) => ({
        id: s.id,
        title: cut(s.name, TITLE_MAX),
        description: duree(s.minutes),
        metadata: s.fromPrice ? t.desPrix(s.cents) : prix(s.cents),
      })),
      // La première est cochée d'avance.
      prestation: (i.services.find((s) => s.id === i.serviceId) ?? i.services[0])?.id ?? '',
      a_supplements: i.supplements.length > 0,
      supplements:
        i.supplements.length > 0
          ? i.supplements.slice(0, LIST_MAX).map((s) => ({ id: s.id, title: cut(s.name, TITLE_MAX), description: t.enPlus(s.minutes, s.cents) }))
          : [{ id: '-', title: '-', description: '-' }],
      supplements_choisis: (i.supplementIds ?? []).filter((id) => i.supplements.some((s) => s.id === id)),
    },
  };
}

export interface FormDay {
  date: string;
  full: boolean;
}

export interface HoraireInput {
  today: string;
  days: FormDay[];
  /** Il existe d'autres jours après ceux-là. */
  moreDays: boolean;
  /** Vide : tous les jours sont complets. */
  day: string;
  /** Les heures montrées pour ce jour. */
  hours: Date[];
  /** L'heure choisie, si elle l'est déjà. */
  hour?: string | undefined;
  /** Il y en a d'autres : lien « Toutes les heures ». */
  moreHours: boolean;
  /** Combien de RDV tiennent encore ce jour-là. */
  places: number;
  /** À dire avant le reste : « Avec Yanis », « Samedi : complet »… */
  note?: string | undefined;
  error?: string | undefined;
}

export const hourId = (d: Date) => d.toISOString();

interface HourGroup {
  title: string;
  hours: Date[];
}

/**
 * Matin (avant 12h), Après-midi, Soir (dès 18h). Meta veut 2 à 20 boutons par bloc : une heure
 * seule rejoint le bloc voisin, un bloc trop long est coupé en deux.
 */
export function groupHours(hours: Date[]): HourGroup[] {
  const names = [t.matin, t.apresMidi, t.soir];
  const groups: { names: string[]; hours: Date[] }[] = [];
  for (const h of hours) {
    const hourOfDay = parisParts(h).hour;
    const name = names[hourOfDay < 12 ? 0 : hourOfDay < 18 ? 1 : 2]!;
    const last = groups.at(-1);
    if (last?.names[0] === name) last.hours.push(h);
    else groups.push({ names: [name], hours: [h] });
  }
  for (let i = groups.findIndex((g) => g.hours.length < CHIPS_MIN); i >= 0 && groups.length > 1; ) {
    const at = i === 0 ? 0 : i - 1;
    const [a, b] = [groups[at]!, groups[at + 1]!];
    groups.splice(at, 2, { names: [...a.names, ...b.names], hours: [...a.hours, ...b.hours] });
    i = groups.findIndex((g) => g.hours.length < CHIPS_MIN);
  }
  return groups
    .flatMap((g) => {
      const parts = Math.ceil(g.hours.length / CHIPS_MAX);
      const size = Math.ceil(g.hours.length / parts);
      return Array.from({ length: parts }, (_, p) => {
        const part = g.hours.slice(p * size, (p + 1) * size);
        return { title: p === 0 ? t.moments(g.names) : t.suite(g.names, part[0]!), hours: part };
      });
    })
    .slice(0, HOUR_GROUPS);
}

export function horaireScreen(i: HoraireInput): FlowScreen {
  const groups = i.hours.length >= CHIPS_MIN ? groupHours(i.hours) : [];
  const filler = i.hours[0] ?? new Date(0);
  const few = i.places > 0 && i.places <= FEW_PLACES;
  const note = [i.note, few ? t.peuDePlaces(t.jour(i.day, i.today), i.places) : ''].filter(Boolean).join('\n');
  const jours = [
    ...i.days.map((d) => ({ id: d.date, title: d.full ? t.jourComplet(d.date, i.today) : t.jour(d.date, i.today) })),
    ...(i.moreDays ? [{ id: MORE_DAYS, title: t.plusDeJours }] : []),
  ];
  // Meta refuse un seul bouton.
  if (jours.length < CHIPS_MIN) jours.push({ id: MORE_DAYS, title: t.pasDAutreJour });
  return {
    screen: 'HORAIRE',
    data: {
      jours,
      jour: i.day ? [i.day] : [],
      a_note: note !== '',
      note: note || '-',
      toutes_visible: i.moreHours,
      une_seule: i.hours.length === 1,
      seule: [{ id: hourId(filler), title: heure(filler) }],
      ...Object.fromEntries(
        GROUPS.flatMap((g) => {
          const group = groups[g - 1];
          const hours = group?.hours ?? [filler, new Date(filler.getTime() + 60_000)];
          return [
            [`bloc${g}`, group !== undefined],
            [`titre${g}`, group?.title ?? '-'],
            [`heures${g}`, hours.map((h) => ({ id: hourId(h), title: heure(h) }))],
            [`choix${g}`, group?.hours.map(hourId).filter((id) => id === i.hour) ?? []],
          ];
        }),
      ),
      ...(i.error ? { error_message: i.error } : {}),
    },
  };
}

/** Toutes les heures cochées à l'écran. Il doit y en avoir une seule. */
export function chosenHours(data: Record<string, unknown>): string[] {
  const from = (v: unknown) => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string' && x !== '');
  return [...new Set([...from(data.seule), ...GROUPS.flatMap((g) => from(data[`heure${g}`]))])];
}

/** Le jour touché : Meta envoie l'ancien et le nouveau, on garde celui qui n'était pas affiché. */
export function chosenDay(value: unknown, current: string): string {
  const days = (Array.isArray(value) ? value : []).filter((v): v is string => typeof v === 'string');
  return days.find((d) => d !== current) ?? current;
}

/** L'heure touchée dans un bloc. Retoucher l'heure choisie l'enlève. */
export function tappedHour(value: unknown, current: string): string {
  const hours = (Array.isArray(value) ? value : []).filter((v): v is string => typeof v === 'string');
  return hours.find((h) => h !== current) ?? hours[0] ?? '';
}

export interface RecapInput {
  salon: string;
  banner: string;
  start: Date;
  barber: string;
  /** Prestation, puis suppléments. */
  services: string[];
  /** Durée publique : celle propre à ce client ne se montre pas. */
  minutes: number;
  cents: number;
  /** RDV déplacé : son heure d'avant. */
  oldStart?: Date | undefined;
  /** « CB, Espèces ». */
  payment?: string | null | undefined;
}

export function recapScreen(i: RecapInput): FlowScreen {
  return {
    screen: 'RECAP',
    data: { recap: [`![${i.salon}](data:image/png;base64,${i.banner})`, t.recap(i)].join('\n\n') },
  };
}

export interface AttenteInput {
  /** `null` : « peu importe le barber ». */
  barber: string | null;
  date: string;
  /** Collègues qui ont de la place ce jour-là. */
  colleagues: FormChoice[];
  /** Il peut aussi attendre n'importe quel barber du salon. */
  canChooseAny: boolean;
}

export const attenteScreen = (i: AttenteInput): FlowScreen => ({
  screen: 'ATTENTE',
  data: {
    complet: t.complet(i.barber, i.date),
    ...Object.fromEntries(
      COLLEAGUES.flatMap((n) => {
        const c = i.colleagues[n - 1];
        return [
          [`a_collegue${n}`, c !== undefined],
          [`collegue${n}`, c?.id ?? '-'],
          [`lien_collegue${n}`, c ? cut(t.voirAvec(c.name), LINK_MAX) : '-'],
        ];
      }),
    ),
    a_tous: i.canChooseAny,
  },
});

export const annulerScreen = (rdv: string): FlowScreen => ({ screen: 'ANNULER', data: { rdv } });
export const retardScreen = (startsAt: Date): FlowScreen => ({ screen: 'RETARD', data: { rdv: fr.retardClient.combien(startsAt) } });
