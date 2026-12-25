/**
 * Schéma complet de la base Fade (étapes 1 à 6).
 *
 * Conventions :
 * - Toutes les dates/heures précises sont en `timestamptz` (stockées en UTC, affichées en Europe/Paris).
 * - Les heures "d'horloge" récurrentes (horaires d'ouverture) sont en `time` + jour de la semaine ISO (1 = lundi … 7 = dimanche).
 * - Les prix sont en centimes (entiers), jamais en décimal.
 *
 * Ce que Drizzle ne sait pas écrire (extension btree_gist, contrainte d'exclusion anti double
 * réservation, RLS) est ajouté à la main dans la migration SQL `drizzle/0001_*.sql`.
 */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  time,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const tstz = (name: string) => timestamp(name, { withTimezone: true });

// ---------------------------------------------------------------------------
// Listes de valeurs (enums)
// ---------------------------------------------------------------------------

/** Qui adhère : le gérant pour l'équipe (salon), chaque barber seul (loueur), ou les deux. */
export const salonModeEnum = pgEnum('salon_mode', ['salon', 'loueur', 'mixte']);
export const barberStatusEnum = pgEnum('barber_status', ['salarie', 'apprenti', 'loueur']);
export const whatsappNumberKindEnum = pgEnum('whatsapp_number_kind', ['test', 'coexistence', 'sim_dediee']);
export const timeBlockKindEnum = pgEnum('time_block_kind', ['bloque', 'jour_off', 'imprevu']);
export const appointmentStatusEnum = pgEnum('appointment_status', [
  'en_attente_oui',
  'confirme',
  'non_confirme',
  'annule',
  'honore',
  'lapin',
]);
export const appointmentSourceEnum = pgEnum('appointment_source', [
  'bot',
  'liste_attente',
  'report_collegue',
  'barber',
]);
export const cancelledByEnum = pgEnum('cancelled_by', ['client', 'barber', 'systeme']);
export const clientLateDecisionEnum = pgEnum('client_late_decision', [
  'je_le_prends',
  'apres_le_suivant',
  'reprend_rdv',
]);
export const waitlistStatusEnum = pgEnum('waitlist_status', ['active', 'proposee', 'servie', 'expiree', 'annulee']);
/**
 * Une offre de place libérée : envoyee = en attente de réponse ; prise = le client a pris la place ;
 * perdue = quelqu'un d'autre l'a prise avant lui ; expiree = plus de réponse dans le délai ;
 * non_envoyee = l'envoi n'a pas pu partir (plafond, refus de Meta…).
 */
export const waitlistOfferStatusEnum = pgEnum('waitlist_offer_status', ['envoyee', 'prise', 'perdue', 'expiree', 'non_envoyee']);
export const delayEventKindEnum = pgEnum('delay_event_kind', ['plus_10', 'plus_20', 'moins_10', 'a_l_heure']);
export const messageCategoryEnum = pgEnum('message_category', ['service', 'utility', 'marketing']);
export const outboundTypeEnum = pgEnum('outbound_type', ['text', 'buttons', 'list', 'template']);
/**
 * `en_cours` = appel à Meta lancé ; puis les statuts renvoyés par Meta.
 * `simule` = mode simulation (WHATSAPP_DRY_RUN=true) : rien n'a été envoyé à Meta.
 */
export const outboundStatusEnum = pgEnum('outbound_status', ['en_cours', 'sent', 'delivered', 'read', 'failed', 'simule']);
export const inboundKindEnum = pgEnum('inbound_kind', ['message', 'status']);
/**
 * Où en est le client dans son parcours (table conversations) :
 * aucune = rien en cours ; menu = 1er message envoyé ; prestation / jour / creneau = liste envoyée ;
 * recap = récap [Oui] [Changer] envoyé ; choix_rdv = liste de ses RDV envoyée (modifier / annuler) ;
 * confirmation_annulation = [Oui, j'annule] [Non] envoyé ; validation = « Oui » en cours de traitement.
 */
export const conversationStepEnum = pgEnum('conversation_step', [
  'aucune',
  'menu',
  'prestation',
  'jour',
  'creneau',
  'recap',
  'choix_rdv',
  'confirmation_annulation',
  'validation',
]);
export const conversationIntentEnum = pgEnum('conversation_intent', ['reserver', 'modifier', 'annuler']);
/**
 * Pourquoi le bot envoie ce message (sert au plafond de modèles payants et au suivi du coût) :
 * conversation = réponse à un message du client (jamais plafonnée) ; rappel = rappel de la veille ;
 * confirmation_matin = message de 10h ; alerte_retard = retard du barber ; place_liberee = offre à la
 * liste d'attente (comptée à part, par créneau libéré) ; imprevu = annulation / déplacement par le
 * barber (jamais plafonné) ; barber = message au numéro perso d'un barber (vérification de retard,
 * retard d'un client…).
 */
export const outboundPurposeEnum = pgEnum('outbound_purpose', [
  'conversation',
  'rappel',
  'confirmation_matin',
  'alerte_retard',
  'place_liberee',
  'imprevu',
  'barber',
]);
/**
 * File de tâches : a_faire = en attente de son heure ; en_cours = prise par un worker ;
 * fait = terminée ; ignore = devenue sans objet (RDV annulé ou déplacé entre-temps) ;
 * echec = toutes les tentatives ont échoué (visible dans les logs).
 */
export const jobStatusEnum = pgEnum('job_status', ['a_faire', 'en_cours', 'fait', 'ignore', 'echec']);
/** Qui ouvre l'écran barber : un barber (son agenda) ou le gérant (le salon). */
export const accessRoleEnum = pgEnum('access_role', ['barber', 'gerant']);

// ---------------------------------------------------------------------------
// Organisation
// ---------------------------------------------------------------------------

export const salons = pgTable('salons', {
  id: id(),
  name: text('name').notNull(),
  timezone: text('timezone').notNull().default('Europe/Paris'),
  mode: salonModeEnum('mode').notNull().default('salon'),
  /** Report vers un collègue quand le barber est complet (réglé par le gérant en mode salon). */
  colleagueReferralEnabled: boolean('colleague_referral_enabled').notNull().default(false),
  /** Rappel la veille pour tous les clients, y compris les habitués fiables. */
  remindEveryone: boolean('remind_everyone').notNull().default(false),
  /** Option : 2e message le matin « Sans confirmation avant 10h, ta place est libérée ». */
  morningConfirmationEnabled: boolean('morning_confirmation_enabled').notNull().default(false),
  morningConfirmationDeadline: time('morning_confirmation_deadline').notNull().default('10:00'),
  /** Heure (Paris) d'envoi du message du matin, le jour du RDV. */
  morningMessageTime: time('morning_message_time').notNull().default('08:00'),
  /** Heure (Paris) d'envoi du rappel, la veille du RDV. */
  reminderTime: time('reminder_time').notNull().default('18:00'),
  /**
   * Heure (Paris) d'envoi du bilan, le dimanche. Jamais avant 20h : la semaine du bilan se ferme le
   * dimanche à 20h (src/summary/period.ts).
   */
  summaryTime: time('summary_time').notNull().default('20:00'),
  /**
   * La fiche de barber du gérant, s'il coupe (même salon, jamais un loueur). Reliée par un script
   * Peuks, ou créée par « Je coupe aussi ». Qu'il coupe en ce moment = cette fiche est active.
   */
  managerBarberId: uuid('manager_barber_id').references((): AnyPgColumn => barbers.id, { onDelete: 'set null' }),
  managerFirstName: text('manager_first_name'),
  /** Numéro WhatsApp perso du gérant, au format international sans « + » (ex. 33612345678). */
  managerPhone: text('manager_phone'),
  /** Adresse du salon, affichée dans la confirmation de RDV (« C'est calé ✅ ») et dans la fiche. */
  address: text('address'),

  // Fiche du salon (« ℹ️ Infos du salon »). Tous les champs sont optionnels ; longueurs plafonnées
  // pour que la fiche tienne dans UN message court. Aux clients d'un barber loueur, seuls
  // l'adresse et l'accès sont montrés : ses prix, paiements et règles sont les siens (CLAUDE.md §5).
  /** Comment venir : métro, étage, code… */
  accessInfo: text('access_info'),
  /** « CB », « Espèces » ou « CB, Espèces » : rien d'autre (cases à cocher, src/agenda/payment.ts). */
  paymentMethods: text('payment_methods'),
  /** Tarifs affichés, en texte libre (ex. « Coupe 20 € · Enfant 15 € »). */
  displayedPrices: text('displayed_prices'),
  /** Règle en cas de retard du client, en texte libre. */
  latePolicy: text('late_policy'),
  /** Lien pour laisser un avis Google (sert seulement au PS de « C'est calé »). */
  googleReviewUrl: text('google_review_url'),
  /** PS « Un avis Google aide beaucoup le salon → lien » en bas de « C'est calé » (activé par défaut). */
  reviewPsEnabled: boolean('review_ps_enabled').notNull().default(true),
  /** Réservation par le formulaire WhatsApp (sinon : les boutons). Réglé par Peuks : npm run formulaire. */
  bookingFormEnabled: boolean('booking_form_enabled').notNull().default(false),
  createdAt: createdAt(),
}, (t) => [
  check('salons_summary_time_ck', sql`${t.summaryTime} between '20:00' and '23:30'`),
  check('salons_address_len_ck', sql`char_length(${t.address}) <= 150`),
  check('salons_access_info_len_ck', sql`char_length(${t.accessInfo}) <= 120`),
  check('salons_payment_methods_ck', sql`${t.paymentMethods} in ('CB', 'Espèces', 'CB, Espèces')`),
  check('salons_displayed_prices_len_ck', sql`char_length(${t.displayedPrices}) <= 300`),
  check('salons_late_policy_len_ck', sql`char_length(${t.latePolicy}) <= 200`),
  check(
    'salons_google_review_url_ck',
    sql`${t.googleReviewUrl} ~ '^https://[^[:space:]]+$' and char_length(${t.googleReviewUrl}) <= 300`,
  ),
]);

/** Logo du salon, pour la bannière du formulaire. À part : on ne le relit pas à chaque message. */
export const salonLogos = pgTable(
  'salon_logos',
  {
    salonId: uuid('salon_id')
      .primaryKey()
      .references(() => salons.id, { onDelete: 'cascade' }),
    type: text('type').$type<'image/png' | 'image/jpeg'>().notNull(),
    /** L'image, en base64. */
    data: text('data').notNull(),
  },
  (t) => [
    check('salon_logos_type_ck', sql`${t.type} in ('image/png', 'image/jpeg')`),
    check('salon_logos_len_ck', sql`char_length(${t.data}) <= 400000`),
  ],
).enableRLS();

/** Plages « sans RDV » d'un salon hybride (le bot répond « passe direct »). */
export const walkInHours = pgTable(
  'walk_in_hours',
  {
    id: id(),
    salonId: uuid('salon_id')
      .notNull()
      .references(() => salons.id, { onDelete: 'cascade' }),
    weekday: smallint('weekday').notNull(),
    startTime: time('start_time').notNull(),
    endTime: time('end_time').notNull(),
  },
  (t) => [
    check('walk_in_hours_weekday_ck', sql`${t.weekday} between 1 and 7`),
    check('walk_in_hours_range_ck', sql`${t.startTime} < ${t.endTime}`),
    index('walk_in_hours_salon_idx').on(t.salonId),
  ],
);

export const barbers = pgTable(
  'barbers',
  {
    id: id(),
    salonId: uuid('salon_id')
      .notNull()
      .references(() => salons.id, { onDelete: 'restrict' }),
    firstName: text('first_name').notNull(),
    status: barberStatusEnum('status').notNull(),
    active: boolean('active').notNull().default(true),
    /** Numéro WhatsApp perso (notifications de secours), format international sans « + ». */
    personalPhone: text('personal_phone'),
    /**
     * Loueur seulement, réglé par lui seul : « envoyer mes clients complets vers un collègue ».
     * Pour un salarié, c'est le réglage du salon qui compte (src/referral/rules.ts).
     */
    colleagueReferralEnabled: boolean('colleague_referral_enabled').notNull().default(false),
    /** Loueur seulement, réglé par lui seul : « recevoir les clients d'un collègue ». */
    colleagueReceiveEnabled: boolean('colleague_receive_enabled').notNull().default(false),
    /** Écart entre deux créneaux de la grille (15 = 10h, 10h15…), compté depuis le début de chaque plage. */
    slotStepMinutes: integer('slot_step_minutes').notNull().default(15),
    /** Délai minimum avant un RDV : pas de créneau proposé dans les N minutes qui viennent. */
    minBookingNoticeMinutes: integer('min_booking_notice_minutes').notNull().default(60),
    // Fiche propre d'un barber LOUEUR (réglée par lui seul, CLAUDE.md §5). Ignorée pour un salarié :
    // ses clients voient la fiche du salon. Mêmes plafonds que la fiche du salon.
    paymentMethods: text('payment_methods'),
    displayedPrices: text('displayed_prices'),
    latePolicy: text('late_policy'),
    /** « T'es à l'heure ? » sur son WhatsApp perso (CLAUDE.md §4.5). Le barber peut couper. */
    delayCheckEnabled: boolean('delay_check_enabled').notNull().default(true),
    /** Jours ISO (1 = lundi … 7 = dimanche) où la vérification part. Par défaut vendredi et samedi. */
    delayCheckDays: smallint('delay_check_days').array().notNull().default(sql`'{5,6}'::smallint[]`),
    /** Dernière vérification envoyée : au plus une toutes les 2 h, et ses boutons portent cette date. */
    delayCheckSentAt: tstz('delay_check_sent_at'),
    /** Dernière réponse à une vérification : les boutons d'un message ne servent qu'une fois. */
    delayCheckAnsweredAt: tstz('delay_check_answered_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('barbers_salon_idx').on(t.salonId),
    check('barbers_slot_step_ck', sql`${t.slotStepMinutes} between 5 and 240`),
    check('barbers_min_notice_ck', sql`${t.minBookingNoticeMinutes} between 0 and 10080`),
    check('barbers_payment_methods_ck', sql`${t.paymentMethods} in ('CB', 'Espèces', 'CB, Espèces')`),
    check('barbers_displayed_prices_len_ck', sql`char_length(${t.displayedPrices}) <= 300`),
    check('barbers_late_policy_len_ck', sql`char_length(${t.latePolicy}) <= 200`),
  ],
);

/**
 * Un numéro WhatsApp branché sur Fade. Il appartient SOIT à un barber (cas par défaut),
 * SOIT à un salon (option « numéro unique du salon »), jamais aux deux.
 */
export const whatsappNumbers = pgTable(
  'whatsapp_numbers',
  {
    id: id(),
    /** Identifiant Meta du numéro, reçu dans metadata.phone_number_id de chaque webhook. */
    phoneNumberId: text('phone_number_id').notNull().unique(),
    displayPhoneNumber: text('display_phone_number').notNull(),
    /** Identifiant du compte WhatsApp Business (WABA), utile pour les modèles (étape 4). */
    wabaId: text('waba_id'),
    /** Formulaire de réservation publié sur ce compte WhatsApp (vide : ce numéro n'a que les boutons). */
    flowId: text('flow_id'),
    barberId: uuid('barber_id').references(() => barbers.id, { onDelete: 'restrict' }),
    salonId: uuid('salon_id').references(() => salons.id, { onDelete: 'restrict' }),
    kind: whatsappNumberKindEnum('kind').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [check('whatsapp_numbers_owner_ck', sql`num_nonnulls(${t.barberId}, ${t.salonId}) = 1`)],
);

// ---------------------------------------------------------------------------
// Agenda du barber
// ---------------------------------------------------------------------------

export const services = pgTable(
  'services',
  {
    id: id(),
    barberId: uuid('barber_id')
      .notNull()
      .references(() => barbers.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    durationMinutes: integer('duration_minutes').notNull(),
    priceCents: integer('price_cents').notNull(),
    active: boolean('active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    /** Proposition de durée acceptée ou ignorée : seules les mesures « Fini » d'après comptent. */
    durationReviewedAt: tstz('duration_reviewed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    check('services_duration_ck', sql`${t.durationMinutes} > 0`),
    check('services_price_ck', sql`${t.priceCents} >= 0`),
    index('services_barber_idx').on(t.barberId),
  ],
);

/**
 * Suppléments cumulables d'un barber (« + barbe ») : ils ajoutent leur durée et leur prix à une
 * prestation. Jamais proposés dans la conversation WhatsApp.
 */
export const supplements = pgTable(
  'supplements',
  {
    id: id(),
    barberId: uuid('barber_id')
      .notNull()
      .references(() => barbers.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    durationMinutes: integer('duration_minutes').notNull(),
    priceCents: integer('price_cents').notNull(),
    active: boolean('active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    check('supplements_duration_ck', sql`${t.durationMinutes} >= 0`),
    check('supplements_price_ck', sql`${t.priceCents} >= 0`),
    index('supplements_barber_idx').on(t.barberId),
  ],
).enableRLS();

/** Horaires de travail : plusieurs plages possibles par jour (ex. 10h-13h puis 14h-19h). */
export const workingHours = pgTable(
  'working_hours',
  {
    id: id(),
    barberId: uuid('barber_id')
      .notNull()
      .references(() => barbers.id, { onDelete: 'cascade' }),
    weekday: smallint('weekday').notNull(),
    startTime: time('start_time').notNull(),
    endTime: time('end_time').notNull(),
  },
  (t) => [
    check('working_hours_weekday_ck', sql`${t.weekday} between 1 and 7`),
    check('working_hours_range_ck', sql`${t.startTime} < ${t.endTime}`),
    index('working_hours_barber_idx').on(t.barberId, t.weekday),
  ],
);

/** Périodes où le barber ne prend personne : créneau bloqué, jour off, imprévu. */
export const timeBlocks = pgTable(
  'time_blocks',
  {
    id: id(),
    barberId: uuid('barber_id')
      .notNull()
      .references(() => barbers.id, { onDelete: 'cascade' }),
    kind: timeBlockKindEnum('kind').notNull(),
    startsAt: tstz('starts_at').notNull(),
    endsAt: tstz('ends_at').notNull(),
    reason: text('reason'),
    createdAt: createdAt(),
  },
  (t) => [
    check('time_blocks_range_ck', sql`${t.startsAt} < ${t.endsAt}`),
    index('time_blocks_barber_idx').on(t.barberId, t.startsAt),
  ],
);

// ---------------------------------------------------------------------------
// Clients et RDV
// ---------------------------------------------------------------------------

/** Un client est rattaché au numéro WhatsApp sur lequel il écrit (donc au barber, ou au salon). */
export const clients = pgTable(
  'clients',
  {
    id: id(),
    whatsappNumberId: uuid('whatsapp_number_id')
      .notNull()
      .references(() => whatsappNumbers.id, { onDelete: 'restrict' }),
    /** Numéro WhatsApp du client tel que Meta le donne (wa_id, ex. 33612345678). */
    waId: text('wa_id').notNull(),
    firstName: text('first_name'),
    honoredCount: integer('honored_count').notNull().default(0),
    lateCancelCount: integer('late_cancel_count').notNull().default(0),
    noShowCount: integer('no_show_count').notNull().default(0),
    /** Retards du client qui ont fini en « Il reprend RDV ». Statistique : sans effet sur « habitué fiable ». */
    lateRebookCount: integer('late_rebook_count').notNull().default(0),
    /** Date d'envoi de la phrase d'information RGPD (null = jamais envoyée). */
    rgpdNoticeSentAt: tstz('rgpd_notice_sent_at'),
    /** Salutation du client reprise par le bot (« Wesh », « Salam »…). Null = « Salut ». */
    greeting: text('greeting'),
    /** Date du dernier PS « avis Google » envoyé à ce client (au plus un tous les 60 jours). */
    lastReviewPsAt: tstz('last_review_ps_at'),
    /** Contact exclu par le barber (famille, potes) : le bot ne lui répond jamais. */
    excluded: boolean('excluded').notNull().default(false),
    /** Il a écrit BOUTONS (formulaire qui ne s'ouvre pas) : pas de formulaire jusqu'à cette date. */
    buttonsUntil: tstz('buttons_until'),
    lastMessageAt: tstz('last_message_at'),
    createdAt: createdAt(),
  },
  (t) => [unique('clients_number_wa_id_uq').on(t.whatsappNumberId, t.waId)],
);

/**
 * Durée d'un client chez un barber, pour une prestation. Le client n'en est jamais informé et le
 * prix ne change pas. Donnée personnelle : effacée avec sa fiche (cascade).
 */
export const clientDurations = pgTable(
  'client_durations',
  {
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    serviceId: uuid('service_id')
      .notNull()
      .references(() => services.id, { onDelete: 'cascade' }),
    /** Null : il suit la durée de la prestation (la ligne ne garde que la date de relecture). */
    minutes: integer('minutes'),
    /** Proposition acceptée ou ignorée : seules les mesures « Fini » d'après comptent. */
    reviewedAt: tstz('reviewed_at'),
  },
  (t) => [
    primaryKey({ columns: [t.clientId, t.serviceId] }),
    check('client_durations_minutes_ck', sql`${t.minutes} is null or ${t.minutes} between 5 and 480`),
  ],
).enableRLS();

/**
 * RDV. La contrainte d'exclusion `appointments_no_overlap` (dans la migration SQL) interdit
 * deux RDV qui se chevauchent pour le même barber quand ils sont confirme / non_confirme / honore.
 *
 * Un RDV n'est écrit ici qu'au clic « Oui » du récap, directement en `confirme` : pendant le
 * parcours, le choix du client vit dans la table `conversations`. Le statut `en_attente_oui`
 * n'est donc pas utilisé (gardé car retirer une valeur d'enum est compliqué sous Postgres) ;
 * il ne bloquerait pas le créneau.
 */
export const appointments = pgTable(
  'appointments',
  {
    id: id(),
    barberId: uuid('barber_id')
      .notNull()
      .references(() => barbers.id, { onDelete: 'restrict' }),
    /** Null si le client a demandé la suppression de ses données (le RDV reste pour les chiffres). */
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    serviceId: uuid('service_id').references(() => services.id, { onDelete: 'set null' }),
    startsAt: tstz('starts_at').notNull(),
    endsAt: tstz('ends_at').notNull(),
    /** Prix au moment de la réservation (pour « créneaux re-remplis en € »). */
    priceCents: integer('price_cents').notNull().default(0),
    status: appointmentStatusEnum('status').notNull().default('en_attente_oui'),
    source: appointmentSourceEnum('source').notNull().default('bot'),
    /** « Reporté depuis <barber> » : le barber complet (ou absent) qui a envoyé le client. */
    referredFromBarberId: uuid('referred_from_barber_id').references(() => barbers.id, { onDelete: 'set null' }),
    confirmedAt: tstz('confirmed_at'),
    cancelledAt: tstz('cancelled_at'),
    cancelledBy: cancelledByEnum('cancelled_by'),
    /** Quand le barber a posé « Lapin » (le bilan compte les lapins signalés dans la semaine). */
    noShowAt: tstz('no_show_at'),
    /** Retard annoncé par le client (« j'ai 10 min de retard »). */
    clientLateMinutes: integer('client_late_minutes'),
    clientLateReportedAt: tstz('client_late_reported_at'),
    clientLateDecision: clientLateDecisionEnum('client_late_decision'),
    clientLateDecidedAt: tstz('client_late_decided_at'),
    /** Décalage (retard du barber) déjà annoncé au client. Ne redescend jamais. */
    notifiedShiftMinutes: integer('notified_shift_minutes').notNull().default(0),
    /** « Il passe après le suivant » : ce client en retard est pris juste après ce RDV. */
    passAfterAppointmentId: uuid('pass_after_appointment_id').references((): AnyPgColumn => appointments.id, { onDelete: 'set null' }),
    /** RDV annulé par un imprévu du barber (date de l'annulation). */
    imprevuAt: tstz('imprevu_at'),
    /** Imprévu : date où le client a été prévenu (message parti, ou case « prévenu » cochée par le barber). */
    imprevuNotifiedAt: tstz('imprevu_notified_at'),
    /** Code secret de la page publique du RDV (/r/<code>) : « est-ce que mon barber a du retard ? ». */
    publicToken: uuid('public_token').notNull().defaultRandom().unique(),
    /** RDV ajouté à la main (source « barber ») : prénom saisi par le barber. Donnée personnelle. */
    manualFirstName: text('manual_first_name'),
    /**
     * Numéro saisi à la main (format WhatsApp), seulement tant que ce client n'a jamais écrit au
     * numéro Peuks. Dès qu'il écrit, le RDV est relié à sa fiche (client_id) et ce champ est vidé.
     * Donnée personnelle.
     */
    manualPhone: text('manual_phone'),
    /** RDV déplacé ou annulé par le barber : date du changement, tant que le client est à prévenir. */
    barberChangeAt: tstz('barber_change_at'),
    /** L'heure que le client connaissait avant ce changement. */
    barberChangeFrom: tstz('barber_change_from'),
    /** Le client a été prévenu (message parti, ou case « J'ai prévenu »). */
    barberChangeNotifiedAt: tstz('barber_change_notified_at'),
    /** RDV annulé parce que le client a fait effacer ses données : le barber le voit sur son écran. */
    clientErasedAt: tstz('client_erased_at'),
    /** Dernier déplacement de ce RDV (par le client ou le barber). */
    movedAt: tstz('moved_at'),
    /** Suppléments compris dans ce RDV : noms, minutes et prix, figés à la réservation. */
    supplementNames: text('supplement_names'),
    supplementMinutes: integer('supplement_minutes').notNull().default(0),
    supplementCents: integer('supplement_cents').notNull().default(0),
    /** Clic sur « Fini ». */
    finishedAt: tstz('finished_at'),
    /** Durée réelle retenue (null : pas de mesure, ou mesure non fiable). Effacée avec le client. */
    measuredMinutes: integer('measured_minutes'),
    createdAt: createdAt(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('appointments_range_ck', sql`${t.startsAt} < ${t.endsAt}`),
    check('appointments_price_ck', sql`${t.priceCents} >= 0`),
    index('appointments_barber_start_idx').on(t.barberId, t.startsAt),
    index('appointments_client_idx').on(t.clientId),
  ],
);

// ---------------------------------------------------------------------------
// Liste d'attente
// ---------------------------------------------------------------------------

export const waitlistEntries = pgTable(
  'waitlist_entries',
  {
    id: id(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    salonId: uuid('salon_id')
      .notNull()
      .references(() => salons.id, { onDelete: 'cascade' }),
    /** Null = « peu importe le barber ». */
    barberId: uuid('barber_id').references(() => barbers.id, { onDelete: 'cascade' }),
    serviceId: uuid('service_id').references(() => services.id, { onDelete: 'set null' }),
    wantedFrom: tstz('wanted_from').notNull(),
    wantedTo: tstz('wanted_to').notNull(),
    /** L'inscription expire après la plage demandée. */
    expiresAt: tstz('expires_at').notNull(),
    status: waitlistStatusEnum('status').notNull().default('active'),
    createdAt: createdAt(),
  },
  (t) => [
    check('waitlist_range_ck', sql`${t.wantedFrom} < ${t.wantedTo}`),
    index('waitlist_lookup_idx').on(t.salonId, t.status, t.wantedFrom),
  ],
);

/**
 * Offres de places libérées. Un créneau libéré est proposé à 3 inscrits en même temps (vague 1),
 * puis, une seule fois, à 3 autres au bout de 30 min (vague 2) si personne ne l'a pris.
 * - `freed_slot_key` : « barberId@début#événement », la même clé que sur outbound_messages.
 * - Un client ne reçoit jamais deux offres pour le même créneau (unicité client + créneau libéré).
 * - Le premier clic gagne : c'est la contrainte d'exclusion des RDV qui tranche.
 */
export const waitlistOffers = pgTable(
  'waitlist_offers',
  {
    id: id(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => waitlistEntries.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    /** Barber du créneau offert (peut différer du barber du client si « peu importe le barber »). */
    barberId: uuid('barber_id')
      .notNull()
      .references(() => barbers.id, { onDelete: 'cascade' }),
    freedSlotKey: text('freed_slot_key').notNull(),
    slotStartsAt: tstz('slot_starts_at').notNull(),
    wave: smallint('wave').notNull().default(1),
    status: waitlistOfferStatusEnum('status').notNull().default('envoyee'),
    expiresAt: tstz('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('waitlist_offers_client_slot_uq').on(t.clientId, t.freedSlotKey),
    index('waitlist_offers_slot_idx').on(t.freedSlotKey),
    index('waitlist_offers_status_idx').on(t.status, t.expiresAt),
    check('waitlist_offers_wave_ck', sql`${t.wave} in (1, 2)`),
  ],
);

// ---------------------------------------------------------------------------
// Retards du barber
// ---------------------------------------------------------------------------

/** Retard cumulé du jour, une ligne par barber et par jour (date locale Europe/Paris). */
export const barberDelays = pgTable(
  'barber_delays',
  {
    id: id(),
    barberId: uuid('barber_id')
      .notNull()
      .references(() => barbers.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    cumulativeMinutes: integer('cumulative_minutes').notNull().default(0),
    /**
     * RDV auquel le retard s'applique en premier (celui en cours ou le prochain au moment du clic),
     * avec son heure prévue en secours s'il est annulé depuis. Vide = clics d'avant l'étape 4C.
     */
    anchorAppointmentId: uuid('anchor_appointment_id').references(() => appointments.id, { onDelete: 'set null' }),
    anchorStartsAt: tstz('anchor_starts_at'),
    /** Augmente à chaque changement de la cascade : seul le dernier changement envoie les alertes. */
    revision: integer('revision').notNull().default(0),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [unique('barber_delays_barber_day_uq').on(t.barberId, t.day)],
);

/** Historique des clics +10 / +20 / −10 / « À l'heure ». */
export const barberDelayEvents = pgTable(
  'barber_delay_events',
  {
    id: id(),
    barberDelayId: uuid('barber_delay_id')
      .notNull()
      .references(() => barberDelays.id, { onDelete: 'cascade' }),
    kind: delayEventKindEnum('kind').notNull(),
    /** Retard cumulé juste après ce clic. */
    cumulativeAfter: integer('cumulative_after').notNull(),
    /** Clic fait en réponse à « T'es à l'heure ? » (sinon : bouton de l'écran). Sert aux mesures. */
    fromCheckin: boolean('from_checkin').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index('barber_delay_events_delay_idx').on(t.barberDelayId)],
);

// ---------------------------------------------------------------------------
// Messages WhatsApp
// ---------------------------------------------------------------------------

/**
 * Chaque message envoyé par le bot. Sert à calculer le coût Meta par RDV et le nombre de
 * messages par numéro et par mois. On ne stocke PAS le texte, seulement la clé du message
 * dans src/messages/fr.ts (RGPD).
 */
export const outboundMessages = pgTable(
  'outbound_messages',
  {
    id: id(),
    whatsappNumberId: uuid('whatsapp_number_id')
      .notNull()
      .references(() => whatsappNumbers.id, { onDelete: 'restrict' }),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    appointmentId: uuid('appointment_id').references(() => appointments.id, { onDelete: 'set null' }),
    category: messageCategoryEnum('category').notNull(),
    type: outboundTypeEnum('type').notNull(),
    /** Clé du texte dans fr.ts (ex. « menu_accueil ») ou nom du modèle Meta. */
    messageKey: text('message_key').notNull(),
    /** Identifiant Meta du message, null si l'envoi a échoué avant d'arriver chez Meta. */
    wamid: text('wamid').unique(),
    status: outboundStatusEnum('status').notNull().default('en_cours'),
    errorCode: text('error_code'),
    /**
     * Infos de facturation renvoyées par Meta dans les statuts (objet `pricing`).
     * Source de vérité : `pricing_type` (regular = facturé ; free_customer_service, free_entry_point
     * = gratuit) + `pricing_category` (le tarif). `billable` est gardé mais Meta l'annonce obsolète.
     * `pricing_subtype` = free_tier quand le message est pris dans les 1 000 gratuits du mois.
     */
    billable: boolean('billable'),
    pricingCategory: text('pricing_category'),
    pricingType: text('pricing_type'),
    pricingSubtype: text('pricing_subtype'),
    /** Pourquoi ce message est parti (plafond de modèles payants, suivi du coût). */
    purpose: outboundPurposeEnum('purpose').notNull().default('conversation'),
    /**
     * Clé d'idempotence de l'envoi : une tâche rejouée réutilise la même clé, et le 2e envoi est
     * refusé par la contrainte d'unicité. Null pour les anciens messages.
     */
    sendKey: text('send_key').unique(),
    /** Message envoyé au numéro perso d'un barber (et non à un client). */
    barberRecipientId: uuid('barber_recipient_id').references(() => barbers.id, { onDelete: 'set null' }),
    /** Créneau libéré proposé (« barberId@début ») : 3 offres au plus par créneau. */
    freedSlotKey: text('freed_slot_key'),
    createdAt: createdAt(),
    statusUpdatedAt: tstz('status_updated_at'),
  },
  (t) => [
    index('outbound_number_created_idx').on(t.whatsappNumberId, t.createdAt),
    index('outbound_appointment_idx').on(t.appointmentId),
    index('outbound_freed_slot_idx').on(t.freedSlotKey),
  ],
);

/**
 * Fenêtre de 24 h des BARBERS : date du dernier message reçu de son numéro perso, par couple
 * (numéro WhatsApp Peuks, barber). Pour les clients, c'est `clients.last_message_at` (un client
 * est déjà rattaché à un seul numéro Peuks). Un barber n'est jamais enregistré comme client.
 */
export const barberWindows = pgTable(
  'barber_windows',
  {
    id: id(),
    whatsappNumberId: uuid('whatsapp_number_id')
      .notNull()
      .references(() => whatsappNumbers.id, { onDelete: 'cascade' }),
    barberId: uuid('barber_id')
      .notNull()
      .references(() => barbers.id, { onDelete: 'cascade' }),
    lastInboundAt: tstz('last_inbound_at').notNull(),
  },
  (t) => [unique('barber_windows_number_barber_uq').on(t.whatsappNumberId, t.barberId)],
);

/**
 * Fenêtre de 24 h du GÉRANT : date du dernier message reçu de `salons.manager_phone`, par couple
 * (numéro WhatsApp Peuks, salon). Un gérant qui est aussi barber passe par `barber_windows`.
 */
export const managerWindows = pgTable(
  'manager_windows',
  {
    id: id(),
    whatsappNumberId: uuid('whatsapp_number_id')
      .notNull()
      .references(() => whatsappNumbers.id, { onDelete: 'cascade' }),
    salonId: uuid('salon_id')
      .notNull()
      .references(() => salons.id, { onDelete: 'cascade' }),
    lastInboundAt: tstz('last_inbound_at').notNull(),
  },
  (t) => [unique('manager_windows_number_salon_uq').on(t.whatsappNumberId, t.salonId)],
);

// ---------------------------------------------------------------------------
// File de tâches
// ---------------------------------------------------------------------------

/**
 * Tâches planifiées, prises par le worker avec SELECT … FOR UPDATE SKIP LOCKED (src/jobs/).
 * - `dedupe_key` : une même tâche n'est jamais planifiée deux fois (ex. « rappel:<rdv> »).
 * - `appointment_id` + `appointment_starts_at` : heure du RDV au moment de la planification. Si le
 *   RDV est annulé ou déplacé entre-temps, la tâche est ignorée.
 * - `payload` : données de la tâche. Pour un message reçu, il contient le texte du client : il est
 *   vidé dès que la tâche est terminée (RGPD).
 */
export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    type: text('type').notNull(),
    runAt: tstz('run_at').notNull(),
    payload: jsonb('payload').notNull().default({}),
    status: jobStatusEnum('status').notNull().default('a_faire'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    lastError: text('last_error'),
    dedupeKey: text('dedupe_key').unique(),
    appointmentId: uuid('appointment_id').references(() => appointments.id, { onDelete: 'set null' }),
    appointmentStartsAt: tstz('appointment_starts_at'),
    lockedAt: tstz('locked_at'),
    finishedAt: tstz('finished_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('jobs_due_idx').on(t.status, t.runAt),
    check('jobs_attempts_ck', sql`${t.attempts} >= 0 and ${t.maxAttempts} >= 1`),
  ],
);

/**
 * Chaque événement reçu de Meta. La clé unique `event_key` rend le traitement idempotent :
 * - message : le wamid du message reçu ;
 * - statut : `${wamid}:${status}`.
 * On ne stocke PAS le contenu des messages.
 */
export const inboundEvents = pgTable(
  'inbound_events',
  {
    id: id(),
    eventKey: text('event_key').notNull().unique(),
    kind: inboundKindEnum('kind').notNull(),
    wamid: text('wamid').notNull(),
    /** phone_number_id Meta tel que reçu (même si le numéro est inconnu chez nous). */
    phoneNumberId: text('phone_number_id').notNull(),
    whatsappNumberId: uuid('whatsapp_number_id').references(() => whatsappNumbers.id, { onDelete: 'set null' }),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    /** Type de message (text, interactive, image…) ou statut (sent, delivered…). */
    detail: text('detail').notNull(),
    receivedAt: tstz('received_at').notNull().defaultNow(),
    processedAt: tstz('processed_at'),
    error: text('error'),
  },
  (t) => [index('inbound_wamid_idx').on(t.wamid)],
);

// ---------------------------------------------------------------------------
// Parcours du client (où il en est)
// ---------------------------------------------------------------------------

/**
 * Mémoire du parcours de chaque client : survit à un redémarrage du serveur.
 * Une seule ligne par client (donc par numéro WhatsApp de barber).
 *
 * - `pending_token` : code unique mis dans le bouton « Oui » (récap ou annulation). Seul un clic
 *   portant ce code est accepté : un vieux récap ou un double clic ne crée jamais deux RDV.
 * - `done_token` : code du dernier « Oui » traité (un 2e clic dessus est ignoré sans réponse).
 * - `bot_messages` : messages envoyés depuis `flow_started_at`, pour le plafond
 *   MAX_BOT_MESSAGES_PER_BOOKING. Remis à zéro après un RDV pris / modifié / annulé, ou après
 *   24 h sans message du client.
 */
export const conversations = pgTable('conversations', {
  id: id(),
  clientId: uuid('client_id')
    .notNull()
    .unique()
    .references(() => clients.id, { onDelete: 'cascade' }),
  step: conversationStepEnum('step').notNull().default('aucune'),
  intent: conversationIntentEnum('intent'),
  serviceId: uuid('service_id').references(() => services.id, { onDelete: 'set null' }),
  /** Jour choisi (date locale Europe/Paris). */
  day: date('day'),
  /** Page affichée (liste des créneaux ou des prestations). */
  page: integer('page').notNull().default(0),
  slotStartsAt: tstz('slot_starts_at'),
  /** Numéro de salon, ou report dans la même conversation : le barber choisi. */
  barberId: uuid('barber_id').references(() => barbers.id, { onDelete: 'set null' }),
  /** Parcours en cours chez un collègue : le barber qui était complet. */
  referredFromBarberId: uuid('referred_from_barber_id').references(() => barbers.id, { onDelete: 'set null' }),
  /** « Peu importe » (numéro de salon) : jours et créneaux de tous les barbers réunis. */
  anyBarber: boolean('any_barber').notNull().default(false),
  /** RDV visé par « Modifier » ou « Annuler ». */
  appointmentId: uuid('appointment_id').references(() => appointments.id, { onDelete: 'set null' }),
  pendingToken: text('pending_token'),
  doneToken: text('done_token'),
  /** Le client a déjà été ramené aux boutons à cette étape (on ne le fait qu'une fois). */
  nudged: boolean('nudged').notNull().default(false),
  /** « Je ne lis pas encore les vocaux » / « Je ne vois pas les photos » : dit une fois, jusqu'au prochain clic. */
  vocalNoticed: boolean('vocal_noticed').notNull().default(false),
  photoNoticed: boolean('photo_noticed').notNull().default(false),
  botMessages: integer('bot_messages').notNull().default(0),
  flowStartedAt: tstz('flow_started_at').notNull().defaultNow(),
  lastInboundAt: tstz('last_inbound_at').notNull().defaultNow(),
  updatedAt: tstz('updated_at').notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Formulaire de réservation WhatsApp
// ---------------------------------------------------------------------------

/**
 * Un formulaire envoyé à un client. Son jeton (seule l'empreinte est stockée) vaut pour CE client
 * sur CE numéro, jusqu'à `expires_at`, et pour une seule action (réserver, déplacer, annuler…).
 * Sert aussi aux chiffres de `npm run couts` : envoyés, terminés, abandonnés, repassés aux boutons.
 * Les choix et le lien avec le client sont effacés au bout de 60 jours, la ligne au bout de 12 mois.
 */
export const flowSessions = pgTable(
  'flow_sessions',
  {
    id: id(),
    tokenHash: text('token_hash').notNull().unique(),
    whatsappNumberId: uuid('whatsapp_number_id')
      .notNull()
      .references(() => whatsappNumbers.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'cascade' }),
    /** Le message qui porte le formulaire (vide : Peuks est passé aux boutons sans l'envoyer). */
    outboundMessageId: uuid('outbound_message_id').references(() => outboundMessages.id, { onDelete: 'set null' }),
    /** Ce que le client a choisi jusqu'ici (src/flows/session.ts). */
    state: jsonb('state').notNull().default({}),
    openedAt: tstz('opened_at'),
    finishedAt: tstz('finished_at'),
    result: text('result').$type<FlowResult>(),
    /** Le RDV pris, déplacé ou annulé. */
    appointmentId: uuid('appointment_id').references(() => appointments.id, { onDelete: 'set null' }),
    /** Passé aux boutons : le client l'a demandé, Meta a refusé, ou le serveur était trop lent. */
    fallbackAt: tstz('fallback_at'),
    fallbackReason: text('fallback_reason').$type<FlowFallback>(),
    expiresAt: tstz('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check('flow_sessions_result_ck', sql`${t.result} in ('rdv', 'deplace', 'annule', 'attente', 'retard', 'collegue')`),
    check('flow_sessions_fallback_ck', sql`${t.fallbackReason} in ('demande', 'refus', 'lenteur')`),
    index('flow_sessions_number_created_idx').on(t.whatsappNumberId, t.createdAt),
    index('flow_sessions_client_idx').on(t.clientId),
    index('flow_sessions_outbound_idx').on(t.outboundMessageId),
  ],
).enableRLS();
export type FlowResult = 'rdv' | 'deplace' | 'annule' | 'attente' | 'retard' | 'collegue';
export type FlowFallback = 'demande' | 'refus' | 'lenteur';

// ---------------------------------------------------------------------------
// Messages que le bot ne comprend pas (mesure pour la future IA, CLAUDE.md §7)
// ---------------------------------------------------------------------------

/**
 * Texte libre que le bot ne lit pas, vocal ou photo, avec l'étape du parcours. Numéros de téléphone
 * et adresses e-mail masqués. JAMAIS l'audio ni la photo. Effacé après 60 jours, ou avec le client.
 */
export const misunderstoodMessages = pgTable(
  'misunderstood_messages',
  {
    id: id(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    type: text('type').$type<'texte' | 'vocal' | 'photo'>().notNull(),
    body: text('body'),
    step: text('step').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check('misunderstood_type_ck', sql`${t.type} in ('texte','vocal','photo')`),
    check('misunderstood_body_ck', sql`${t.type} = 'texte' or ${t.body} is null`),
    check('misunderstood_len_ck', sql`char_length(${t.body}) <= 500`),
    index('misunderstood_created_idx').on(t.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Report vers un collègue qui a son propre numéro
// ---------------------------------------------------------------------------

/**
 * Code « RDV-7F3K » du lien wa.me envoyé au client : valable 30 min, une seule fois, sur le numéro
 * du collègue. AUCUNE donnée du client ici : le collègue ne sait rien tant qu'il n'a pas écrit.
 */
export const referralCodes = pgTable('referral_codes', {
  id: id(),
  code: text('code').notNull().unique(),
  /** Numéro Peuks sur lequel le code est attendu (celui du collègue). */
  whatsappNumberId: uuid('whatsapp_number_id')
    .notNull()
    .references(() => whatsappNumbers.id, { onDelete: 'cascade' }),
  barberId: uuid('barber_id')
    .notNull()
    .references(() => barbers.id, { onDelete: 'cascade' }),
  originBarberId: uuid('origin_barber_id')
    .notNull()
    .references(() => barbers.id, { onDelete: 'cascade' }),
  serviceId: uuid('service_id')
    .notNull()
    .references(() => services.id, { onDelete: 'cascade' }),
  startsAt: tstz('starts_at').notNull(),
  expiresAt: tstz('expires_at').notNull(),
  usedAt: tstz('used_at'),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------------------
// Accès à l'écran barber
// ---------------------------------------------------------------------------

/**
 * Lien secret personnel vers l'écran barber (https://…/b/<code>). Seule l'empreinte SHA-256 du
 * code est stockée : la base seule ne permet pas d'ouvrir l'écran. Un lien coupé (`revoked_at`)
 * ferme aussitôt toutes les sessions ouvertes avec lui.
 * - rôle `barber` : l'agenda de CE barber (`barber_id` obligatoire) ;
 * - rôle `gerant` : le salon (`barber_id` vide). Il ne voit jamais l'agenda d'un loueur (§5).
 */
export const accessLinks = pgTable(
  'access_links',
  {
    id: id(),
    salonId: uuid('salon_id')
      .notNull()
      .references(() => salons.id, { onDelete: 'cascade' }),
    barberId: uuid('barber_id').references(() => barbers.id, { onDelete: 'cascade' }),
    role: accessRoleEnum('role').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    createdAt: createdAt(),
    lastUsedAt: tstz('last_used_at'),
    revokedAt: tstz('revoked_at'),
  },
  (t) => [
    check(
      'access_links_role_ck',
      sql`(${t.role} = 'barber' and ${t.barberId} is not null) or (${t.role} = 'gerant' and ${t.barberId} is null)`,
    ),
    index('access_links_salon_idx').on(t.salonId),
  ],
);
