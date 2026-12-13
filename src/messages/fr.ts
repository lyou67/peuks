/**
 * TOUS les textes envoyés aux clients. Tutoiement, court, simple.
 * Modifie les textes ici : des tests vérifient qu'ils restent sous les limites de Meta
 * (1024 caractères pour un message à boutons, 20 par bouton, 24 par ligne de liste…).
 */
import { parisDate, parisParts } from '../agenda/time.js';

/** Boutons du menu (parcours en 2 messages, quand les prestations ne tiennent pas dans le 1er). */
export const MENU_BUTTONS = [
  { id: 'menu_reserver', title: 'Réserver' },
  { id: 'menu_modifier', title: 'Modifier' },
  { id: 'menu_annuler', title: 'Annuler' },
] as const;

// ---------------------------------------------------------------------------
// Dates, heures, prix en français
// ---------------------------------------------------------------------------

const JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MOIS_COURTS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

function decoupe(date: string): { jour: string; numero: number; mois: number } {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return { jour: JOURS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!, numero: d, mois: m - 1 };
}

export const majuscule = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** « samedi 19 déc. » (date locale AAAA-MM-JJ) */
export function jourCourt(date: string): string {
  const { jour, numero, mois } = decoupe(date);
  return `${jour} ${numero} ${MOIS_COURTS[mois]}`;
}

/** « samedi 19 décembre » */
export function jourLong(date: string): string {
  const { jour, numero, mois } = decoupe(date);
  return `${jour} ${numero} ${MOIS[mois]}`;
}

/** « 14h » ou « 14h30 », heure de Paris. */
export function heure(instant: Date): string {
  const { hour, minute } = parisParts(instant);
  return minute === 0 ? `${hour}h` : `${hour}h${String(minute).padStart(2, '0')}`;
}

/** « samedi 19 déc. à 14h » */
export const quand = (instant: Date) => `${jourCourt(parisDate(instant))} à ${heure(instant)}`;

/** 2500 → « 25 € » ; 2550 → « 25,50 € » */
export function prix(cents: number): string {
  const euros = Math.floor(cents / 100);
  const reste = cents % 100;
  return reste === 0 ? `${euros} €` : `${euros},${String(reste).padStart(2, '0')} €`;
}

/** 30 → « 30 min » ; 60 → « 1h » ; 90 → « 1h30 » */
export function duree(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, '0')}`;
}

/** Nom de prestation dans une phrase : « coupe + barbe ». */
export const enPhrase = (nom: string) => (nom ? nom[0]!.toLowerCase() + nom.slice(1) : nom);

// ---------------------------------------------------------------------------
// Textes
// ---------------------------------------------------------------------------

export const fr = {
  bonjour: (nom: string) => `Salut ! Ici le WhatsApp de ${nom} ✂️`,
  tuVeuxFaireQuoi: 'Tu veux faire quoi ?',
  choisisPrestationPourReserver: 'Choisis ta prestation pour réserver 👇',
  dejaUnRdv: (instant: Date) => `📅 Tu as déjà un RDV ${quand(instant)}.`,
  dejaDesRdv: (nombre: number, prochain: Date) => `📅 Tu as déjà ${nombre} RDV à venir (le prochain ${quand(prochain)}).`,

  /**
   * Phrase d'information RGPD, ajoutée au PREMIER message envoyé à un nouveau client
   * (dans le même message que le menu, pour ne pas payer un message de plus).
   */
  infoRgpd: (barber: string) => `ℹ️ On garde ton numéro et ton prénom juste pour tes RDV. Pour les effacer, dis-le à ${barber}.`,

  // Menu en liste (1er message)
  boutonListeAccueil: 'Choisir',
  sectionPrestations: 'Réserver',
  sectionMonRdv: 'Mon RDV',
  ligneModifier: 'Modifier mon RDV',
  ligneAnnuler: 'Annuler mon RDV',
  sectionSalon: 'Le salon',
  ligneInfos: 'ℹ️ Infos du salon',
  descriptionPrestation: (minutes: number, cents: number) => `${duree(minutes)} · ${prix(cents)}`,
  pasDePrestation: (nom: string) => `Les RDV en ligne ne sont pas encore ouverts ici. ${nom} te répond dès que possible 🙂`,

  // Liste des prestations
  choisisPrestation: 'Choisis ta prestation 👇',
  boutonListePrestations: 'Prestations',
  autresPrestations: 'Autres prestations ▸',

  // Liste des jours
  choisisJour: (prestation: string) => `${prestation} : choisis ton jour 👇`,
  choisisNouveauJour: (prestation: string) => `${prestation} : choisis ton nouveau jour 👇`,
  rdvActuel: (instant: Date) => `Ton RDV actuel : ${quand(instant)}.`,
  boutonListeJours: 'Voir les jours',
  descriptionJour: (nombre: number, premier: Date, relatif: string | null) =>
    `${relatif ? `${relatif} · ` : ''}${nombre === 1 ? `1 créneau à ${heure(premier)}` : `${nombre} créneaux dès ${heure(premier)}`}`,
  aujourdhui: "Aujourd'hui",
  demain: 'Demain',
  autrePrestation: 'Autre prestation',
  aucunJour: (prestation: string) => `Plus de place pour « ${prestation} » ces 4 prochaines semaines 😕`,

  // Liste des créneaux
  choisisHeure: (date: string, prestation: string) => `${majuscule(jourCourt(date))} · ${prestation}\nChoisis ton heure 👇`,
  boutonListeHeures: 'Voir les heures',
  plusTard: 'Plus tard ▸',
  apres: (instant: Date) => `Après ${heure(instant)}`,
  plusTot: '◂ Plus tôt',
  avant: (instant: Date) => `Avant ${heure(instant)}`,
  autreJour: 'Autre jour',

  // Récap
  recap: (instant: Date, prestation: string) => `${majuscule(quand(instant))}, ${enPhrase(prestation)}, c'est bon ?`,
  recapModif: (nouveau: Date, ancien: Date, prestation: string) =>
    `${majuscule(quand(nouveau))} au lieu de ${quand(ancien)}, ${enPhrase(prestation)}, c'est bon ?`,
  oui: 'Oui',
  changer: 'Changer',

  // Confirmation : le seul accusé de réception, il doit éviter toute question au barber.
  cale: (barber: string) => `C'est calé avec ${barber} ✅`,
  change: (barber: string) => `C'est changé ✅ Ton nouveau RDV avec ${barber} :`,
  ligneQuand: (instant: Date) => `📅 ${majuscule(jourLong(parisDate(instant)))} à ${heure(instant)}`,
  lignePrestation: (prestation: string, cents: number) => `✂️ ${prestation} · ${prix(cents)}`,
  ligneAdresse: (salon: string, adresse: string | null) => `📍 ${adresse ? `${salon}, ${adresse}` : salon}`,
  pourModifier: 'Pour modifier ou annuler, écris-moi ici.',
  /**
   * Dernière ligne de « C'est calé », au plus une fois tous les 60 jours par client, seulement pour
   * un habitué (3 RDV honorés) et si le salon a donné son lien d'avis. Exception voulue à la règle
   * « pas de marketing » (CLAUDE.md §6) : pas de message en plus, et la même phrase pour tous.
   */
  psAvis: (lien: string) => `Un avis Google aide beaucoup le salon → ${lien}`,

  // Fiche du salon (clic sur « ℹ️ Infos du salon ») : seulement les champs remplis, en un message.
  fiche: {
    titre: (salon: string) => (salon ? `ℹ️ ${salon}` : 'ℹ️ Infos du salon'),
    adresse: (adresse: string | null, acces: string | null) => `📍 ${[adresse, acces].filter(Boolean).join(' · ')}`,
    paiement: (texte: string) => `💳 Paiement : ${texte}`,
    tarifs: (texte: string) => `💈 Tarifs : ${texte}`,
    ageEnfant: (age: number) => `👶 Enfants à partir de ${age} ${age > 1 ? 'ans' : 'an'}`,
    retard: (texte: string) => `⏱️ Retard : ${texte}`,
  },

  // Modifier / annuler
  aucunRdv: "Tu n'as pas de RDV à venir.",
  quelRdvModifier: 'Quel RDV tu veux modifier ?',
  quelRdvAnnuler: 'Quel RDV tu veux annuler ?',
  boutonListeRdv: 'Mes RDV',
  ligneRdv: (instant: Date) => `${majuscule(jourCourt(parisDate(instant)))} ${heure(instant)}`,
  confirmerAnnulation: (instant: Date, prestation: string | null) =>
    `Tu annules ton RDV de ${quand(instant)}${prestation ? ` (${enPhrase(prestation)})` : ''} ?`,
  ouiAnnuler: "Oui, j'annule",
  nonGarder: 'Non, je garde',
  annule: (instant: Date) => `C'est annulé ✅ Ton RDV de ${quand(instant)} est bien supprimé.\nPour en reprendre un, écris-moi ici.`,
  rdvIntrouvable: "Ce RDV n'est plus modifiable.",

  // Phrases ajoutées en tête d'un message renvoyé
  creneauPris: "Aïe, ce créneau vient d'être pris 😕",
  jourPlein: 'Plus de place ce jour-là 😕',
  relanceBoutons: "Pour l'instant je marche seulement avec les boutons 🙂",
  plusAJour: "Ce message n'est plus à jour 🙂",
  /** « Non, je garde » cliqué après « Oui, j'annule » (on ne peut pas griser un bouton déjà envoyé). */
  tropTardAnnule: "Trop tard, ton RDV est déjà annulé 🙂\nTu veux en reprendre un ?",

  /** Plafond de messages du bot atteint pour ce RDV : on passe la main au barber. */
  plafond: (barber: string) => `Je te laisse voir directement avec ${barber} 🙂`,

  // Messages PRÉ-REMPLIS dans un lien wa.me, envoyés à la main par le barber depuis son écran
  // (étape 3 : le bot n'envoie encore ni alerte de retard ni imprévu). Aucun coût Meta.
  barberEcrit: {
    imprevu: (prenom: string | null, debut: Date, memeJour: boolean) =>
      `Salut${prenom ? ` ${prenom}` : ''}, imprévu ${memeJour ? "aujourd'hui" : 'de mon côté'} : ton RDV de ${
        memeJour ? heure(debut) : quand(debut)
      } est annulé. Réponds-moi pour en reprendre un.`,
    retard: (prenom: string | null, debut: Date, nouveau: Date) =>
      `Salut${prenom ? ` ${prenom}` : ''}, j'ai un peu de retard : ton RDV de ${heure(debut)} passe à ${heure(nouveau)}. Désolé !`,
    /** Jamais d'obligation de venir plus tôt (CLAUDE.md §4.5). */
    plusTot: (prenom: string | null, possible: Date) =>
      `Salut${prenom ? ` ${prenom}` : ''}, ça avance mieux que prévu : tu peux venir à ${heure(possible)} si t'es dispo. Sinon pas de souci, viens à l'heure que je t'ai dite.`,
  },
} as const;
