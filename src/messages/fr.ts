/**
 * TOUS les textes envoyés aux clients. Tutoiement, court, simple.
 * Modifie les textes ici : des tests vérifient qu'ils restent sous les limites de Meta
 * (1024 caractères pour un message à boutons, 20 par bouton, 24 par ligne de liste…).
 */
import { daysBetween, parisDate, parisParts } from '../agenda/time.js';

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

/** « Auj. », « Demain », « Lun. 11 » : tient dans un petit bouton. */
export function jourMini(date: string, aujourdhui: string): string {
  const ecart = daysBetween(aujourdhui, date);
  if (ecart === 0) return 'Auj.';
  if (ecart === 1) return 'Demain';
  const { jour, numero } = decoupe(date);
  return `${majuscule(jour.slice(0, 3))}. ${numero}`;
}

/** Nom de prestation dans une phrase : « coupe + barbe ». */
export const enPhrase = (nom: string) => (nom ? nom[0]!.toLowerCase() + nom.slice(1) : nom);

// ---------------------------------------------------------------------------
// Salutation miroir : ce que le client dit en premier → ce que le bot répond. Accents, majuscules
// et lettres répétées sont ignorés (« wshhh », « Salaaam »). Tout le reste → « Salut ».
// ---------------------------------------------------------------------------

export const SALUTATION_PAR_DEFAUT = 'Salut';

export const SALUTATIONS: readonly (readonly [variantes: readonly string[], reponse: string])[] = [
  [['salam', 'slm'], 'Salam'],
  [['salam aleykoum', 'assalamou aleykoum', 'salam alaykoum'], 'Wa aleykoum salam'],
  [['wsh', 'wesh'], 'Wesh'],
  [['shalom'], 'Shalom'],
  [['bonjour'], 'Bonjour'],
  [['bonsoir'], 'Bonsoir'],
  [['yo'], 'Yo'],
  [['hey'], 'Hey'],
  [['cc'], 'Cc'],
  [['coucou'], 'Coucou'],
];

// ---------------------------------------------------------------------------
// Textes
// ---------------------------------------------------------------------------

export const fr = {
  // Le formulaire WhatsApp. Meta : 30 caractères par titre de choix, 35 pour le bouton du bas, 25 pour un lien.
  formulaire: {
    message: (salutation: string = SALUTATION_PAR_DEFAUT) => `${salutation} 👋\nPrends ton RDV en 30 secondes.`,
    accroche: 'Prends ton RDV en 30 secondes.',
    messageRdv: (salutation: string = SALUTATION_PAR_DEFAUT) => `${salutation} 👋`,
    pourGerer: 'Pour le déplacer, l’annuler ou en prendre un autre, c’est ici 👇',
    messageDeplacer: 'Choisis ta nouvelle heure ici 👇',
    messageAnnuler: 'Pour annuler, c’est ici 👇',
    messageRetard: 'Dis-moi ici combien de retard t’as 👇',
    relance: 'Pour l’instant je ne comprends pas les messages, appuie sur le bouton 🙂',
    secours: 'Ça ne s’ouvre pas ? Écris BOUTONS',
    bouton: 'Prendre RDV',
    boutonRdv: 'Mon RDV',
    boutonDeplacer: 'Déplacer mon RDV',
    boutonAnnuler: 'Annuler mon RDV',
    boutonRetard: 'Je suis en retard',
    expire: 'Ce formulaire n’est plus valable. Écris-nous pour en avoir un nouveau.',

    commeDHabitude: 'Comme d’habitude ?',
    tuVeuxQuoi: 'Tu veux faire quoi ?',
    oui: 'Oui',
    autreChose: 'Non, autre chose',
    autreChoseDetail: 'Je choisis le barber, la prestation ou les deux',
    commeDHabitudeRdv: 'Un RDV comme d’habitude',
    prendreRdv: 'Prendre un RDV',
    prendreRdvDetail: 'Je choisis tout',
    deplacer: 'Déplacer mon RDV',
    annuler: 'Annuler mon RDV',
    enRetard: 'Je suis en retard',
    /** « Samedi 9 janv. à 14h, dégradé avec Karim » */
    rdv: (debut: Date, prestation: string | null, barber: string) =>
      `${majuscule(quand(debut))}${prestation ? `, ${enPhrase(prestation)}` : ''} avec ${barber}`,
    habitude: (prestations: string[], barber: string, cents: number) => `${prestations.join(' + ')} avec ${barber} · ${prix(cents)}`,

    titreReserver: 'Prendre RDV',
    avecQui: 'Avec qui ?',
    peuImporte: 'Peu importe',
    desPrix: (cents: number) => `dès ${prix(cents)}`,
    des: (debut: Date | null, aujourdhui: string) => {
      if (!debut) return 'Complet en ce moment';
      const date = parisDate(debut);
      const ecart = daysBetween(aujourdhui, date);
      if (ecart === 0) return `Dès ${heure(debut)} aujourd’hui`;
      return `Dès ${ecart === 1 ? 'demain' : jourCourt(date)} ${heure(debut)}`;
    },
    quoi: 'Tu veux quoi ?',
    supplements: 'Un petit plus ?',
    enPlus: (minutes: number, cents: number) =>
      [minutes > 0 ? `+ ${duree(minutes)}` : '', `+ ${prix(cents)}`].filter(Boolean).join(' · '),
    continuer: 'Continuer',

    titreHoraire: 'Choisis ton heure',
    quelJour: 'Quel jour ?',
    jour: jourMini,
    jourComplet: (date: string, aujourdhui: string) => `${jourMini(date, aujourdhui)} · complet`,
    plusDeJours: 'Plus de jours',
    pasDAutreJour: 'C’est tout',
    avec: (barber: string) => `Avec ${barber}`,
    auLieuDe: (ancien: Date) => `Ton RDV actuel : ${quand(ancien)}`,
    jourDemandeComplet: (jour: string) => `${jour} : complet. Touche ce jour pour être prévenu.`,
    toutComplet: 'Tout est complet. Touche un jour pour être prévenu si une place se libère.',
    plusDePlace: 'Plus de place pour cette prestation en ce moment.',
    peuDePlaces: (jour: string, places: number) => `${jour} : ${places === 1 ? 'plus qu’une place' : `plus que ${places} places`}`,
    quelleHeure: 'Quelle heure ?',
    matin: 'Matin',
    apresMidi: 'Après-midi',
    soir: 'Soir',
    /** Deux moments réunis : « Matin et après-midi ». */
    moments: (noms: string[]) => noms.map((n, i) => (i === 0 ? n : n.toLowerCase())).join(noms.length > 2 ? ', ' : ' et '),
    suite: (noms: string[], debut: Date) => `${noms.at(-1)}, dès ${heure(debut)}`,
    derniereHeure: 'La dernière place',
    toutesLesHeures: 'Toutes les heures',
    choisisUneHeure: 'Choisis une heure.',
    uneSeuleHeure: 'Garde une seule heure.',
    vientDEtrePris: 'Ce créneau vient d’être pris. Choisis-en un autre.',

    titreRecap: 'Ton RDV',
    recap: (r: { start: Date; services: string[]; barber: string; minutes: number; cents: number; oldStart?: Date | undefined; payment?: string | null | undefined }) =>
      [
        majuscule(jourLong(parisDate(r.start))),
        `# ${heure(r.start)}`,
        ...(r.oldStart ? [`au lieu de ${quand(r.oldStart)}`] : []),
        [
          `| Prestation | ${r.services.join(' + ')} |`,
          '| --- | --- |',
          `| Avec | **${r.barber}** |`,
          `| Durée | **${duree(r.minutes)}** |`,
          `| Prix, à payer sur place | **${prix(r.cents)}** |`,
          ...(r.payment ? [`| Paiement | ${r.payment} |`] : []),
        ].join('\n'),
        'Un empêchement ? Écris « annuler » ici, à tout moment.',
      ].join('\n\n'),
    confirmer: 'Confirmer',

    titreAttente: 'Liste d’attente',
    complet: (barber: string | null, date: string) => (barber ? `${barber} est complet ${jourLong(date)}` : `C’est complet ${jourLong(date)}`),
    collegueDispo: 'Il y a de la place ce jour-là avec :',
    voirAvec: (barber: string) => `Voir avec ${barber}`,
    nImporteQui: 'N’importe quel barber du salon',
    attenteExplication: 'On te prévient ici dès qu’une place se libère. La première personne qui répond la prend.',
    quelMoment: 'Quel moment t’arrange ?',
    plages: { matin: 'Matin', apres_midi: 'Après-midi', soir: 'Soir' },
    prevenir: 'Préviens-moi',

    titreAnnuler: 'Annuler',
    annulerCeRdv: 'Tu annules ce RDV ?',
    annulerSinon: 'Sinon, ferme juste cette page : ton RDV est gardé.',
    ouiAnnuler: 'Oui, j’annule',
    titreRetard: 'En retard',
    combien: 'Combien de retard ?',
    prevenirBarber: 'Prévenir mon barber',
  },

  bonjour: (nom: string, salutation: string = SALUTATION_PAR_DEFAUT) => `${salutation} ! Ici le WhatsApp de ${nom} ✂️`,

  // Numéro du salon : « Avec qui ? »
  equipe: {
    commeDHabitude: (barber: string, absent: boolean) =>
      `Avec ${barber} comme d'habitude ?${absent ? ` (${barber} est absent aujourd'hui)` : ''}`,
    autreBarber: 'Autre barber',
    monRdv: 'Mon RDV',
    quoiMonRdv: 'Tu veux faire quoi avec ton RDV ?',
    avecQui: 'Avec qui ?',
    boutonListe: 'Choisir',
    section: 'Les barbers',
    peuImporteDescription: 'Le premier créneau libre',
    absent: "absent aujourd'hui",
    avec: (barber: string) => `Avec ${barber}.`,
    /** Quand aucun barber n'est encore choisi. */
    tonBarber: 'ton barber',
  },

  // Report vers un collègue (le barber est complet).
  report: {
    jourComplet: (complet: string, collegues: string[]) => `${complet} complet · ${collegues.join(' et ')} dispo`,
    intro: (complet: string, date: string, collegues: string[]) =>
      `${complet} est complet ${jourCourt(date)}. ${collegues.join(' et ')} ${collegues.length > 1 ? 'ont' : 'a'} de la place au salon :`,
    section: (barber: string, cents: number) => `${barber} · ${prix(cents)}`,
    avecPrix: (barber: string, cents: number) => `avec ${barber} · ${prix(cents)}`,
    sinon: 'Sinon',
    prevenir: '🔔 Préviens-moi',
    prevenirDescription: (barber: string, date: string) => `Si ${barber} se libère ${jourCourt(date).split(' ')[0]}`,
    lien: (barber: string, instant: Date) =>
      `Pour prendre ${quand(instant)} avec ${barber}, écris-lui : appuie sur le bouton, puis envoie le message tout prêt. Le lien marche 30 min.`,
    boutonLien: (barber: string) => (`Écrire à ${barber}`.length <= 20 ? `Écrire à ${barber}` : 'Écrire au barber'),
    codeInvalide: "Ce lien n'est plus valable 🙂",
    /** Sur le planning du collègue. */
    reporteDepuis: (barber: string) => `reporté depuis ${barber}`,
  },
  tuVeuxFaireQuoi: 'Tu veux faire quoi ?',
  choisisPrestationPourReserver: 'Choisis ta prestation pour réserver 👇',
  dejaUnRdv: (instant: Date) => `📅 Tu as déjà un RDV ${quand(instant)}.`,
  dejaDesRdv: (nombre: number, prochain: Date) => `📅 Tu as déjà ${nombre} RDV à venir (le prochain ${quand(prochain)}).`,

  /**
   * Phrase d'information RGPD, ajoutée au PREMIER message envoyé à un nouveau client
   * (dans le même message que le menu, pour ne pas payer un message de plus).
   */
  infoRgpd: () => 'ℹ️ On garde ton numéro et ton prénom pour tes RDV, et 60 jours les messages que je ne comprends pas. Pour tout effacer, écris SUPPRIMER.',

  // Vocal ou photo : le bot le dit une fois, puis remet les choix.
  vocalNonLu: 'Je ne lis pas encore les vocaux, choisis ici 👇',
  photoNonVue: (barber: string) => `Je ne vois pas les photos, montre-la à ${barber} au salon 👇`,

  // « SUPPRIMER » : effacement demandé par le client lui-même.
  suppression: {
    question: "Je supprime tes infos et j'annule tes RDV à venir ?",
    oui: 'Oui, supprimer',
    non: 'Non',
    refus: "Ok, je ne supprime rien 🙂",
    faite: (annules: boolean) =>
      annules ? "C'est fait ✅ Tes infos sont supprimées et tes RDV à venir sont annulés." : "C'est fait ✅ Tes infos sont supprimées.",
  },

  // Menu en liste (1er message)
  boutonListeAccueil: 'Choisir',
  sectionPrestations: 'Réserver',
  sectionMonRdv: 'Mon RDV',
  ligneModifier: 'Modifier mon RDV',
  ligneAnnuler: 'Annuler mon RDV',
  sectionSalon: 'Le salon',
  ligneInfos: 'ℹ️ Infos du salon',
  descriptionPrestation: (minutes: number, cents: number) => `${duree(minutes)} · ${prix(cents)}`,
  /** « Peu importe » : les prix changent d'un barber à l'autre. */
  descriptionPrestationDes: (minutes: number, cents: number) => `${duree(minutes)} · dès ${prix(cents)}`,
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
  toutesLesHeures: 'Toutes les heures',
  deA: (premier: Date, dernier: Date) => `De ${heure(premier)} à ${heure(dernier)}`,

  // Liste d'attente (le barber est complet)
  ligneAttente: 'Me prévenir 🔔',
  descriptionAttente: 'Si une place se libère',
  boutonAttente: 'Me prévenir 🔔',
  attenteJours: (prestation: string) => `${prestation} : tu veux être prévenu pour quel jour ? 👇`,
  boutonListeJoursPleins: 'Jours complets',
  descriptionJourPlein: 'Complet pour le moment',
  attentePlage: (date: string) => `${majuscule(jourCourt(date))} : tu préfères quand ?`,
  plages: { m: 'Matin', a: 'Après-midi', s: 'Soir' },
  attenteBarber: (barber: string) => `Tu veux que je te prévienne pour ${barber} seulement, ou pour n'importe quel barber du salon ?`,
  seulement: (barber: string) => (`${barber} seulement`.length <= 20 ? `${barber} seulement` : 'Lui seulement'),
  peuImporte: 'Peu importe',
  attenteNotee: (date: string, plage: string, barber: string | null) =>
    `C'est noté ✅ Je te préviens ici dès qu'une place se libère ${jourCourt(date)} (${plage.toLowerCase()})${barber ? ` chez ${barber}` : ''}.\nLe premier qui clique la prend.`,
  attenteDejaNotee: "C'est déjà noté ✅ Je te préviens dès qu'une place se libère.",
  attenteImpossible: "Cette plage est déjà passée 🙂 Choisis un autre jour.",
  offreDejaPrise: "Aïe, cette place vient d'être prise 😕\nTu restes sur la liste d'attente : je te préviens si une autre se libère.",
  offreExpiree: "Cette offre a expiré 🙂\nTu restes sur la liste d'attente tant que ta plage n'est pas passée.",
  placeLiberee: "Ta place a été libérée faute de réponse 😕\nTu veux en reprendre une ?",

  // Récap
  recap: (instant: Date, prestation: string) => `${majuscule(quand(instant))}, ${enPhrase(prestation)}, c'est bon ?`,
  recapAvec: (instant: Date, barber: string, prestation: string, cents: number) =>
    `${majuscule(quand(instant))} avec ${barber}, ${enPhrase(prestation)}, ${prix(cents)}, c'est bon ?`,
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
  /** Ligne de « C'est calé » : lien vers la page publique du RDV (pas de message en plus). */
  ligneSuiviRetard: (barber: string, lien: string) => `⏱️ Voir si ${barber} a du retard → ${lien}`,

  // Retard du barber. Fenêtre fermée, c'est le modèle `alerteRetard` qui part (mêmes infos).
  alerteRetard: (barber: string, prevue: Date, nouvelle: Date, lien: string | null) =>
    `Info retard : ${barber} a du retard aujourd'hui. Pour ton RDV de ${heure(prevue)}, viens plutôt vers ${heure(nouvelle)}. Désolé pour l'attente !${
      lien ? `\nSuivre en direct → ${lien}` : ''
    }`,
  /** Jamais d'obligation de venir plus tôt (CLAUDE.md §4.5). */
  peutVenirPlusTot: (possible: Date) =>
    `Ça avance mieux que prévu : tu peux venir à ${heure(possible)} si t'es dispo. Sinon pas de souci, garde l'heure qu'on t'a donnée.`,

  // Retard d'un client (§4.6).
  ligneRetard: '⏱️ Je suis en retard',
  boutonReprendreRdv: 'Reprendre RDV',
  retardClient: {
    combien: (debut: Date) => `Pour ton RDV de ${heure(debut)}, t'as combien de retard ?`,
    choix: { 5: '5 min', 10: '10 min', 15: '15 min +' } as Record<number, string>,
    note: "C'est noté, ton barber te confirme.",
    dejaNote: "C'est déjà noté, t'inquiète.",
    jeLePrends: (barber: string, passage: Date) => `C'est bon, ${barber} t'attend. Passage prévu vers ${heure(passage)}.`,
    apresLeSuivant: (barber: string, passage: Date) => `${barber} prend le client suivant et te prend juste après, vers ${heure(passage)}.`,
    reprend: (barber: string, debut: Date) =>
      `Désolé, ${barber} ne pourra pas te prendre : ton RDV de ${heure(debut)} est annulé. Ça ne compte pas comme une annulation de ta part. On t'en trouve un autre ?`,
    placeGardee: (barber: string) => `${barber} n'a pas pu répondre tout de suite. Ta place est gardée, viens dès que tu peux.`,
  },

  // Imprévu du barber (§4.7). Fenêtre fermée, c'est le modèle `imprevu` qui part.
  imprevu: {
    message: (barber: string, debut: Date) => `Désolé, ${barber} a un imprévu et ne peut pas te prendre ${quand(debut)}. On te trouve un autre créneau ?`,
    onFaitComment: (debut: Date) => `Ton RDV de ${quand(debut)} est annulé. On fait comment ?`,
    collegue: (barber: string, creneau: Date) => `${barber} peut te prendre à ${heure(creneau)}.`,
    prendreAvec: (barber: string) => `Prendre avec ${barber}`,
    avec: (barber: string) => `Avec ${barber}`,
    autreJour: 'Autre jour',
    jAnnule: "J'annule",
    recap: (barber: string, creneau: Date, prestation: string) => `${majuscule(quand(creneau))} avec ${barber}, ${prestation.toLowerCase()}, c'est bon ?`,
    plusDePlace: "Plus de place chez un collègue ce jour-là. On regarde un autre jour ?",
    pasDeSouci: "Pas de souci, et encore désolé. Écris-moi quand tu veux reprendre un RDV.",
  },

  /** Page publique d'un RDV (/r/<code>). Aucune donnée personnelle. */
  pageRetard: {
    aLHeure: (barber: string) => `${barber} est à l'heure`,
    retard: (barber: string, minutes: number) => `${barber} a ~${minutes} min de retard`,
    decale: 'Ton passage est décalé',
    passageA: (instant: Date) => `Passage prévu à ${heure(instant)}`,
    passageVers: (instant: Date) => `Passage prévu vers ${heure(instant)}`,
    plusTard: (barber: string, instant: Date) => `Ton RDV avec ${barber} est ${quand(instant)}`,
    reviens: 'Reviens ici le jour J pour voir s’il a du retard.',
    annule: "Ce RDV n'est plus prévu.",
    passe: 'Ce RDV est passé.',
    invalide: 'Ce lien ne marche pas.',
    majAuto: 'La page se met à jour toute seule.',
  },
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
    retard: (texte: string) => `⏱️ Retard : ${texte}`,
  },

  // Le barber déplace un RDV saisi à la main. Fenêtre fermée : pas de modèle, il prévient lui-même.
  rdvDeplace: (barber: string, ancien: Date, nouveau: Date) =>
    `Info RDV : ${barber} a déplacé ton RDV du ${quand(ancien)} au ${quand(nouveau)}. Si ça ne te va pas, tu peux le changer ici.`,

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
    deplace: (prenom: string | null, ancien: Date, nouveau: Date) =>
      `Salut${prenom ? ` ${prenom}` : ''}, j'ai déplacé ton RDV du ${quand(ancien)} au ${quand(nouveau)}. Dis-moi si ça ne te va pas.`,
    annule: (prenom: string | null, debut: Date) =>
      `Salut${prenom ? ` ${prenom}` : ''}, ton RDV de ${quand(debut)} est annulé. Réponds-moi pour en reprendre un.`,
    /** Jamais d'obligation de venir plus tôt (CLAUDE.md §4.5). */
    plusTot: (prenom: string | null, possible: Date) =>
      `Salut${prenom ? ` ${prenom}` : ''}, ça avance mieux que prévu : tu peux venir à ${heure(possible)} si t'es dispo. Sinon pas de souci, viens à l'heure que je t'ai dite.`,
  },
} as const;

/**
 * Modèles WhatsApp (catégorie UTILITY), soumis à Meta par `npm run meta:templates -- soumettre`.
 * Ils servent quand la fenêtre de 24 h est FERMÉE. Fenêtre ouverte, le même texte part en message
 * libre (gratuit dans le quota), avec les mêmes boutons.
 *
 * Règles Meta (doc officielle, vérifiée le 15/12/2026) :
 * - le texte ne doit ni COMMENCER ni FINIR par une variable (« … à {{heure}}. » est refusé :
 *   un point ne suffit pas, constaté le 15/12/2026) ;
 * - variables nommées : minuscules et « _ » seulement, ex. {{heure_prevue}} ;
 * - pas trop de variables pour la longueur du texte ; 1024 caractères max ;
 * - bouton « réponse rapide » : 25 caractères max (et 20 pour la version message libre) ;
 * - rien de promotionnel, sinon Meta les reclasse en « marketing » (plus cher).
 * Modifier un texte ici = le resoumettre à Meta (nouveau nom, ex. peuks_rappel_veille_v2).
 */
export const modeles = {
  rappelVeille: {
    corps: 'Rappel : RDV demain à {{heure}} avec {{barber}} ({{prestation}}). Tu viens ?',
    boutons: ['Je viens', "J'annule"],
    exemples: { heure: '14h30', barber: 'Karim', prestation: 'coupe + barbe' },
  },
  confirmationMatin: {
    corps: "Ton RDV de {{heure}} avec {{barber}} n'est pas confirmé. Sans réponse avant {{heure_limite}}, ta place est libérée.",
    boutons: ['Je viens', "J'annule"],
    exemples: { heure: '14h30', barber: 'Karim', heure_limite: '10h' },
  },
  alerteRetard: {
    corps: "Info retard : {{barber}} a du retard aujourd'hui. Pour ton RDV de {{heure_prevue}}, viens plutôt vers {{nouvelle_heure}}. Désolé pour l'attente !",
    boutons: [],
    exemples: { barber: 'Karim', heure_prevue: '15h', nouvelle_heure: '15h20' },
  },
  placeLiberee: {
    corps:
      "Tu es sur la liste d'attente de {{barber}}. Une place s'est libérée {{jour}} à {{heure}}. Le premier qui clique la prend.",
    boutons: ['Je la prends'],
    exemples: { barber: 'Karim', jour: 'samedi 19 déc.', heure: '15h30' },
  },
  imprevu: {
    corps: 'Désolé, {{barber}} a un imprévu et ne peut pas te prendre {{jour}} à {{heure}}. On te trouve un autre créneau ?',
    boutons: ['Reprendre RDV'],
    exemples: { barber: 'Karim', jour: 'samedi 19 déc.', heure: '14h' },
  },
  /** Au numéro perso du barber (CLAUDE.md §4.5). */
  verifRetard: {
    corps: "T'es à l'heure ? Prochain client à {{heure}}, réponds en un clic.",
    boutons: ['Oui', '+10', '+20'],
    exemples: { heure: '16h' },
  },
  /** Au numéro perso du barber quand un client annonce un retard (CLAUDE.md §4.6). */
  retardClient: {
    corps: 'Retard client : {{client}} a {{minutes}} min de retard (RDV de {{heure}}).',
    boutons: ['Je le prends', 'Après le suivant', 'Il reprend RDV'],
    exemples: { client: 'Sami', minutes: '10', heure: '15h' },
  },
  /** Au numéro perso du barber : un client a écrit SUPPRIMER et avait un RDV. Aucune donnée de lui. */
  rdvAnnuleBarber: {
    corps: 'Info planning : le RDV du {{jour}} à {{heure}} est annulé. Le client a fait effacer ses infos, la place est libre.',
    boutons: [],
    exemples: { jour: 'samedi 26 décembre', heure: '14h' },
  },
  // Bilan du dimanche (CLAUDE.md §4.9), au numéro perso du barber ou du gérant. Meta refuse un
  // retour à la ligne DANS une variable : une ligne fixe par chiffre.
  bilanSemaine: {
    corps:
      "Ta semaine ({{periode}}) :\n• RDV pris : {{rdv}}\n• Annulations à l'avance : {{annulations}}\n• Places re-remplies : {{places}}\n• Envoyés chez un collègue : {{collegue}}\n• Prévenus d'un retard : {{retards}}\n• Lapins : {{lapins}}\nBon dimanche !",
    boutons: [],
    exemples: { periode: 'du 13 au 20 déc.', rdv: '42', annulations: '4', places: '3 (60 €)', collegue: '2', retards: '5', lapins: '1' },
  },
  /** Gérant qui coupe aussi : le total de l'équipe, puis sa ligne à lui. Un seul message. */
  bilanGerant: {
    corps:
      "Ta semaine ({{periode}}) :\n• RDV pris : {{rdv}}\n• Annulations à l'avance : {{annulations}}\n• Places re-remplies : {{places}}\n• Envoyés chez un collègue : {{collegue}}\n• Prévenus d'un retard : {{retards}}\n• Lapins : {{lapins}}\nToi : {{toi}}\nBon dimanche !",
    boutons: [],
    exemples: { periode: 'du 13 au 20 déc.', rdv: '42', annulations: '4', places: '3 (60 €)', collegue: '2', retards: '5', lapins: '1', toi: '15 RDV, 1 lapin' },
  },
  /** Au gérant : les loueurs, avec leur occupation et rien d'autre (CLAUDE.md §5). */
  bilanFauteuils: {
    corps: 'Occupation des fauteuils ({{periode}}) : {{fauteuils}}. Bon dimanche !',
    boutons: [],
    exemples: { periode: 'du 13 au 20 déc.', fauteuils: 'Karim 72 %, Yanis 58 %' },
  },
} as const;

/** Valeurs des variables des modèles de bilan. */
export const bilan = {
  /** « du 13 au 20 déc. » ou « du 27 déc. au 3 janv. » (dates locales). */
  periode: (debut: string, fin: string) => {
    const a = decoupe(debut);
    const b = decoupe(fin);
    return `du ${a.numero}${a.mois === b.mois ? '' : ` ${MOIS_COURTS[a.mois]}`} au ${b.numero} ${MOIS_COURTS[b.mois]}`;
  },
  places: (nombre: number, cents: number) => (nombre === 0 ? '0' : `${nombre} (${prix(cents)})`),
  toi: (rdv: number, lapins: number) => `${rdv} RDV, ${lapins} ${lapins > 1 ? 'lapins' : 'lapin'}`,
  fauteuils: (liste: { prenom: string; pourcent: number }[]) => liste.map((f) => `${f.prenom} ${f.pourcent} %`).join(', '),
};

/** Remplace les {{variables}} d'un modèle par leurs valeurs (version message libre). */
export function remplir(corps: string, valeurs: Record<string, string>): string {
  return corps.replace(/\{\{([a-z_]+)\}\}/g, (_, nom: string) => {
    const v = valeurs[nom];
    if (v === undefined) throw new Error(`Variable {{${nom}}} sans valeur`);
    return v;
  });
}
