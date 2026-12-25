# CLAUDE.md — Projet Peuks (Memolyou)

Ce fichier est le cahier des charges permanent du projet. Lis-le en entier avant chaque tâche.
Si une demande contredit une règle de ce fichier, signale-le avant d'écrire du code.

---

## 1. Le produit en une phrase

Peuks est un service de prise de RDV pour barbers. **Le cœur du produit est WhatsApp.**
Un seul abonnement, même prix quel que soit le canal.

- **Peuks WhatsApp (produit complet)** : pour les barbers qui prennent leurs RDV sur papier, au téléphone, sur WhatsApp ou sur Snap. Les clients réservent sur le numéro Peuks du barber (lien dans la bio Snap ou Insta, QR code au salon, numéro donné au téléphone). Toutes les fonctionnalités : réservation (texte, boutons, vocaux), rappels, liste d'attente, retards, imprévu, bilan.
- **Peuks Instagram (option, produit incomplet)** : pour les barbers qui prennent leurs RDV en DM Instagram. La réservation se fait dans le DM (Instagram API with Instagram Login). Meta n'autorise aucun message automatique plus de 24 h après le dernier message du client : donc **pas de rappel la veille**, alerte de retard seulement si la fenêtre de 24 h est ouverte, liste d'attente seulement pour les clients qui ont écrit dans les 24 h. Le client peut passer sur WhatsApp au récap pour avoir tout le reste (voir §4.1bis).
- Les deux canaux partagent **le même moteur de réservation et le même agenda**. Un barber peut activer les deux.

- Équipe / marque : **Memolyou**. Société porteuse : **NEW Life SAS**.
- Nom du produit : **Peuks**.
- Cible V1 : salons de 2 à 5 barbers, coupe entre 15 et 30 €, au moins 50 % de l'activité sur RDV, RDV pris aujourd'hui sur papier, au téléphone, sur Snap, WhatsApp ou Instagram, sans Planity ni Booksy.
- Langue du bot : **français, tutoiement, ton simple et direct** (clientèle jeune). Pas de jargon. Messages courts.
- Fuseau horaire : **Europe/Paris** partout. Stocker en UTC (`timestamptz`), afficher en Europe/Paris. Gérer les changements d'heure.

Le dossier produit complet est dans `docs/` (s'il y est). En cas de doute, ce fichier fait foi.

---

## 2. Stack technique (décidée, ne pas changer sans demander)

- **Node.js + TypeScript** (strict).
- Serveur HTTP : **Fastify**.
- Base de données : **Postgres sur Supabase**. Accès via **Drizzle ORM** avec migrations versionnées dans le repo.
- Tests : **Vitest**.
- Hébergement : **Railway** (un service web + la base Supabase).
- Développement local : tunnel **cloudflared** (ou ngrok) pour exposer le webhook à Meta.
- WhatsApp : **WhatsApp Cloud API** de Meta, en appels HTTP directs (pas de SDK tiers non officiel).
- IA (étapes 6 et 7 seulement) : API Claude pour le tri « demande de RDV ou message perso » (étape 6, Instagram) puis pour comprendre le texte libre (étape 7) ; API de transcription pour les vocaux (étape 7).
- Instagram (étape 6) : **Instagram API with Instagram Login**, appels HTTP directs, comme pour WhatsApp.
- Version de l'API Graph de Meta : variable d'environnement `GRAPH_API_VERSION`. Vérifier la version courante dans la documentation officielle de Meta, ne pas la deviner.

Configuration uniquement par variables d'environnement. Maintenir un `.env.example` à jour.
**Aucun secret dans le code ni dans git.**

---

## 3. Architecture WhatsApp

- **Un numéro WhatsApp par salon (mode salon) ou par loueur (mode loueur).** Chaque numéro a un `phone_number_id` Meta.
  Le webhook route chaque message entrant vers le bon salon / barber grâce à `metadata.phone_number_id`.
- Sur un numéro de salon, le bot demande « Avec qui ? ». Un numéro par barber reste possible : le modèle de données doit permettre les deux cas.
- **Pilote** : eSIM achetée par NEW Life SAS, jamais résiliée. **Avant 10 salons** : tester un fournisseur de numéros compatible avec l'API WhatsApp.
- **Coexistence** (numéro WhatsApp Business existant du barber, qui garde son appli et peut répondre à la main) : **à tester sur le pilote**.
- Un numéro peut aussi être une **SIM dédiée** gérée uniquement par Peuks.
- En développement : **numéro de test Meta**, qui ne peut écrire qu'à 5 numéros déclarés.

### Règles du webhook (non négociables)
1. **Vérifier la signature** `X-Hub-Signature-256` avec l'App Secret sur le corps brut de la requête. Rejeter si invalide.
2. **Répondre 200 vite** (< 1 s), puis traiter le message (Meta renvoie le webhook s'il n'a pas de réponse rapide).
3. **Idempotence** : Meta peut envoyer le même événement plusieurs fois. Stocker l'id de chaque message traité (`wamid`) et ignorer les doublons.
4. Gérer aussi les webhooks de **statuts** (sent, delivered, read, failed) : les enregistrer, ne pas y répondre.
5. Ne jamais planter sur un type de message inconnu (image, sticker, localisation…) : logguer et répondre poliment si pertinent.

---

## 4. Règles métier (le cœur du produit)

### 4.1 Prise de RDV
- Le client écrit à son barber, ou envoie un vocal.
- Les créneaux sont proposés **sous forme de liste interactive**, avec la confirmation dans le même message quand c'est possible (moins de messages = moins de coûts).
- **Récap obligatoire avant tout enregistrement** : « Samedi 14h, coupe + barbe, c'est bon ? [Oui] [Changer] ». **Sans le clic « Oui », aucun RDV n'est créé.**
  - **Seule exception : le RDV ajouté à la main par le barber** (« + Ajouter un RDV » ou appui sur une place libre de la semaine), pour lui, par le gérant pour ses salariés, jamais par le gérant chez un loueur. Pas de délai minimum, même contrainte anti double réservation, numéro facultatif. Il compte dans les retards et l'occupation, **pas** dans « RDV pris par Peuks ». **Aucun WhatsApp à un client qui n'a jamais écrit au numéro Peuks** (« pas de rappel »).
- Le client peut modifier ou annuler tout seul.
- Si le barber est complet : proposer un collègue du salon (si le report est activé) avec un lien `wa.me` vers le WhatsApp du collègue et le créneau pré-rempli, ou l'inscription en liste d'attente :
  « Karim est complet samedi aprèm. Yanis a 15h30 au salon → [Prendre avec Yanis] [Préviens-moi si Karim se libère] ».
- **Report vers un collègue : fait** (23/12/2026, voir « Étape 5bis »). Coupé par défaut ; en mode loueur il faut « envoyer » chez A ET « recevoir » chez B.
- **Numéro du salon : « Avec qui ? »** (habitué : « Avec Luffy comme d'habitude ? » ; nouveau : la liste des barbers + « Peu importe »).
- **Salutation miroir** : le 1er message (et celui d'un retour après 24 h) reprend le bonjour du client (« Salam », « Wesh »… sinon « Salut »). Jamais un autre mot de son message, jamais dans un modèle.
- **Salon hybride** : le bot ne gère que les plages sur RDV. Pour les autres : « Sans RDV de 10h à 19h, passe direct. »
- **Ordre de construction** : d'abord un parcours **100 % boutons** (Réserver / Modifier / Annuler → prestation → jour → créneau → récap → Oui). L'IA vient après, par-dessus. **Si l'IA ne comprend pas, on retombe sur les boutons. Le bot ne bloque jamais.**

### 4.1bis Option Instagram : le récap et le passage à WhatsApp
- Les boutons et réponses rapides Instagram font **20 caractères maximum**. Le bénéfice est écrit dans le texte du récap, pas dans les boutons.
- Récap : « Samedi 20 déc. à 14h avec Luffy, coupe + barbe, 25 €. Tu veux être prévenu s'il a du retard ? » **[Oui + alertes] [Oui] [Changer]**
- **Le RDV est enregistré au clic sur « Oui + alertes » ou « Oui », jamais avant.**
- **« Oui + alertes »** : la confirmation contient un lien `wa.me` avec un **code unique pré-rempli** (ex. `RAPPEL-7F3K`). Quand le client l'envoie sur WhatsApp, on relie son RDV Instagram à son numéro et on enregistre son accord pour les rappels. Il a ensuite toutes les fonctionnalités.
- **Dans les deux cas (« Oui + alertes » ET « Oui »)**, la confirmation contient aussi : le lien « Ajouter à mon agenda » (fichier `.ics` avec alarme 2 h avant) et le lien « Voir si Luffy a du retard » (page web publique propre au RDV, lien secret, **aucune donnée personnelle visible**). Si le client clique « Oui + alertes » sans jamais envoyer le code sur WhatsApp, il garde ces deux filets de sécurité.
- Le bot se présente comme « l'assistant de réservation de [barber] ».
- Bouton « Parler à [prénom] » si le texte fait 20 caractères maximum, sinon « Parler au barber » : la conversation passe à la boîte de réception Instagram (Conversation Routing) et **le bot se met en pause** sur cette conversation.
- **Avant de brancher Instagram en production** : tri par IA « demande de RDV ou message perso », réglé sur de vraies conversations du salon pilote. **Dans le doute, le bot ne répond pas.**
- À mesurer : part des clients qui cliquent « Oui + alertes », et part de ceux qui envoient ensuite le code sur WhatsApp.

### 4.2 Calcul des créneaux
- Dépend : des horaires du barber, de ses jours off, des créneaux bloqués, de la durée de chaque prestation, des RDV existants.
- **Aucune double réservation possible**, même si deux clients cliquent en même temps : contrainte d'exclusion Postgres (`btree_gist`, `tstzrange`) sur (barber, période) pour les RDV actifs. Ne pas compter uniquement sur une vérification applicative.
- **Grille de 15 min** (réglable par barber), plus les heures **collées** à un RDV, un blocage, une pause ou l'ouverture (arrondies à 5 min, ex. 10h20). La fermeture ne compte pas.
- **Pas de petit trou** : une heure qui laisserait moins que la plus courte prestation du barber n'est pas proposée, **sauf s'il n'y a rien d'autre ce jour-là** (la règle ne rend jamais une journée « complète »).
- **1re liste** : 8 heures au plus (le premier créneau, les collées, des heures rondes réparties), puis « Toutes les heures ».
- **Au « Oui » et à « Je la prends », seule la place libre compte** (horaires, blocages, RDV) : ni grille ni règle du trou, sinon faux « déjà pris ».
- Calcul dans `src/agenda/slots.ts`, sans rien de l'affichage (le futur formulaire le réutilisera).

### 4.2bis Durées
- Durée et prix par prestation ET par barber. **Suppléments** cumulables (« + barbe ») : ils ajoutent durée et prix. Réglés par qui règle les prix, cochés sur un RDV à la main, dans le fichier d'installation ou **dans le formulaire WhatsApp**. **Aucune question dans la conversation par boutons** ; un barber peut créer une prestation « Dégradé + barbe ».
- **Durée d'un client** chez un barber, pour une prestation : −5 / +5 depuis le RDV. Elle passe avant celle de la prestation, vaut pour les réservations suivantes (le RDV affiché ne bouge pas). **Le client n'en est jamais informé, le prix ne change pas** ; la liste des prestations montre la durée publique.
- **« Fini »** (facultatif) sur un RDV du jour commencé : durée réelle, comptée depuis le plus tardif entre l'heure prévue et le « Fini » précédent. **Pas de mesure** si le client a signalé un retard, si le barber était en retard sans « Fini » au RDV précédent, si le RDV a été déplacé le jour même, ou si la durée est sous la moitié ou au-dessus du double de la durée prévue. « Fini » ne change ni le planning ni les retards.
- **Durées proposées**, à la **médiane** des 10 dernières mesures (arrondie à 5 min), jamais appliquées seules : 3 mesures sur une prestation → proposition pour la prestation (validée par le gérant pour un salarié, par le loueur chez lui) ; 3 mesures sur un même client avec 10 min d'écart ou plus → proposition pour ce client (validée par qui gère sa journée). « Ignorer » : seules de nouvelles mesures en reproposent une. Les RDV avec supplément ne comptent pas.
- **Aucun message de plus par réservation.** Sans mesure ni réglage, tout marche comme avant. Calculs dans `src/agenda/durations.ts`, sans rien de l'affichage.

### 4.3 Rappels
- **Toujours** un rappel la veille pour : les nouveaux clients, les RDV du vendredi et du samedi, les créneaux très demandés.
- **Pas de rappel du mardi au jeudi** pour les **habitués fiables** (5 RDV honorés, aucune annulation tardive). Une « annulation tardive » = annulation par le client à moins de `LATE_CANCEL_HOURS=3` h du RDV, place libérée faute de réponse au message de 10h, ou **lapin** signalé par le barber (compteur `clients.late_cancel_count`). **Jamais** sur un Imprévu ni sur une annulation faite par le barber.
- **L'éligibilité est évaluée à l'envoi**, pas à la planification : la tâche `rappel_veille` est toujours planifiée (la veille à 18h, réglable par salon) ; non éligible → « ignorée ». « Créneau très demandé » = liste d'attente non vide sur la plage du RDV. Lundi et dimanche : rappel même pour un habitué fiable (seuls mardi à jeudi sont exemptés). Un RDV pris après l'heure d'envoi n'a pas de rappel.
- **Honoré automatique** : 24 h après l'heure du RDV, sauf « Lapin » posé par le barber (possible de l'heure du RDV jusqu'à 24 h après).
- Le salon peut activer le rappel pour tout le monde.
- Rappel avec boutons **[Je viens] [J'annule]**.
  - « Je viens » → RDV confirmé dans le planning, **aucun message de réponse**.
  - « J'annule » → créneau libéré puis proposé à la liste d'attente.
  - **Pas de réponse → la place est GARDÉE.** Le RDV est marqué « non confirmé » dans le planning du barber.
- Option activable : 2e message le matin « Sans confirmation avant 10h, ta place est libérée. » Le créneau n'est libéré **qu'après** ce message et l'heure limite. Message envoyé à 8h (réglage salon `morning_message_time`), heure limite = 10h ; seulement si pas de réponse au rappel ; aucun message après la libération ; RDV à moins d'1 h de l'heure limite : ni message ni libération (place gardée).

### 4.4 Liste d'attente
- Le client s'inscrit pour un barber et une plage (ex. samedi aprèm), ou « peu importe le barber ».
- Quand un créneau se libère : il est proposé **aux 3 premiers en même temps**. **Le premier qui clique le prend** (« Je la prends » vaut le « Oui » du récap ; clics simultanés tranchés par la contrainte d'exclusion Postgres). Les autres reçoivent « déjà pris, tu restes sur la liste ».
- Une offre est valable 30 min (`WAITLIST_OFFER_MINUTES`). Si personne n'a pris le créneau à la fin, **une 2e vague** part vers les 3 inscrits suivants, **une seule fois**, et seulement si le RDV est encore à plus de 2 h. Pas de 3e vague. Jamais deux offres au même client pour le même créneau.
- L'inscription expire après la plage demandée (matin / après-midi / soir). Elle est proposée dans le parcours quand le barber est complet.

### 4.5 Retards du barber
- Boutons **+10**, **+20**, **−10**, **« À l'heure »**. Le retard cumulé est toujours affiché.
- Seuls les clients **décalés de plus de 10 minutes** sont prévenus de leur nouvelle heure.
- **Un trou dans le planning absorbe le retard** : les clients après le trou ne sont pas décalés.
- Un client déjà prévenu d'un décalage **n'est jamais rappelé pour venir plus tôt**. Au plus : « Tu peux venir à 15h30 si t'es dispo », sans obligation.
- **Le retard d'un barber ne touche jamais les clients d'un autre barber.**
- **Vérification des retards** : pas de bouton « Fini » obligatoire après chaque coupe. Peuks envoie au barber : « T'es à l'heure ? **[Oui] [+10] [+20]** ».
  - Le message part sur le **WhatsApp personnel du barber, depuis le numéro Peuks du salon**. Ses boutons ont **le même effet que les boutons de retard de l'écran Peuks**.
  - Le numéro personnel de chaque barber est enregistré comme **« numéro barber »** : il n'est **jamais traité comme un client** (pas de menu de réservation, pas de filtre anti-perso).
  - Seulement aux **heures de pointe** : vendredi et samedi par défaut, réglable par barber.
  - Au maximum **une fois toutes les 2 h** (`DELAY_CHECKIN_INTERVAL_MINUTES=120`), pendant les horaires de travail, quand il a des RDV.
  - Pas d'envoi si le barber a utilisé un bouton de retard dans les 2 dernières heures. Le barber peut couper ces vérifications.
  - À mesurer : vérifications envoyées, réponses, retards signalés.

### 4.6 Retard d'un client
- Le client écrit « j'ai 10 min de retard » → le barber reçoit une notification avec trois choix : **[Je le prends] [Il passe après le suivant] [Il reprend RDV]**.
- Le client reçoit d'abord « C'est noté, ton barber te confirme », puis la décision.
- **Sans réponse du barber dans les 5 minutes, la place est gardée.** Rien d'automatique contre le client.

### 4.7 Imprévu du barber
- Bouton « Imprévu » : les clients concernés sont prévenus et on leur propose un autre barber du salon ou un autre jour.

### 4.8 Filtre anti-perso
- Le bot ne répond **qu'aux messages qui parlent de RDV**.
- Le barber peut exclure des contacts (famille, potes) : le bot ne leur répond jamais.
- **Dans le doute, le bot ne répond pas** et laisse le barber répondre lui-même.

### 4.8bis Ce que le bot ne comprend pas (mesure avant l'IA)
- **Vocal** : « Je ne lis pas encore les vocaux, choisis ici 👇 ». **Photo** : « Je ne vois pas les photos, montre-la à [barber] au salon 👇 ». Puis le menu ou l'étape en cours. Une fois chacun, jusqu'au prochain clic.
- **Numéro dédié à Peuks** (`whatsapp_numbers.kind` = `sim_dediee` ou `test`) : toujours. **Numéro habituel d'un barber** (`coexistence`) : seulement si un parcours est en cours ; sinon ni réponse ni enregistrement.
- On enregistre (`misunderstood_messages`) : type, texte (jamais l'audio ni la photo), étape, date. Numéros et adresses e-mail masqués, 500 caractères au plus, effacé après 60 jours. Un simple bonjour et une phrase de retard reconnue ne sont pas enregistrés.
- `npm run incompris` : par semaine, nombre, % des conversations, abandon comparé aux autres, 50 derniers messages sans nom ni numéro. « A réservé » est calculé à la lecture.

### 4.9 Bilan du dimanche
- Envoyé sur le **WhatsApp perso**, le dimanche à 20h (réglable par salon, de 20h à 23h30). Message libre si la fenêtre de 24 h est ouverte, sinon modèle utility. **Un modèle que Meta classe en marketing n'est pas utilisé.** Semaine sans activité : pas d'envoi.
- **Période : du dimanche 20h au dimanche 20h, heure de Paris.** Elle ne dépend pas de l'heure d'envoi : les semaines se touchent, rien ne se perd.
- **Uniquement des chiffres vérifiables**, comptés en base sur la période :
  - RDV pris par Peuks : RDV créés (bot, liste d'attente, chez un collègue) ;
  - annulations à l'avance : annulés par le client, au moins `LATE_CANCEL_HOURS` h avant le RDV ;
  - places re-remplies : RDV pris par « Je la prends » et pas réannulés, nombre et somme des prix, ex. « 3 (60 €) » ;
  - envoyés chez un collègue : clients avec un RDV « reporté depuis » ce barber, pris chez un autre (barber complet, imprévu, liste « peu importe le barber ») ;
  - prévenus d'un retard : RDV distincts avec une alerte de retard partie (« tu peux venir plus tôt » ne compte pas) ;
  - lapins signalés : « Lapin » posé dans la période (date du clic).
- Jamais de chiffre estimé du type « lapins évités ». Jamais de coût Meta dans le bilan (`npm run couts` seulement).
- **Qui reçoit quoi** : chaque barber ses chiffres ; le gérant le total de ses salariés et apprentis. **Gérant qui est aussi barber : un seul message**, le total de l'équipe puis « Toi : X RDV, Y lapins ».
- **Loueurs** : le gérant reçoit, dans un message à part, **uniquement l'occupation de leurs fauteuils**. Formule :
  **occupation = minutes des RDV réservés ou honorés (ni annulés, ni lapins) ÷ minutes d'ouverture du barber, sur la période.**
  Minutes d'ouverture = ses horaires (pauses exclues) moins ses créneaux bloqués, jours off et imprévus. Un RDV ne compte que pour sa partie dans les horaires. Arrondi au % ; un loueur sans horaires n'apparaît pas.
- Le **numéro du gérant** (`salons.manager_phone`, réglé sur son écran, onglet « Bilan ») n'est **jamais traité comme un client**, comme un numéro barber.

---

## 5. Modes et statut des barbers

| | Mode salon (salariés, apprentis) | Mode loueur (loue son fauteuil) |
|---|---|---|
| Qui adhère | Le gérant pour l'équipe | Chaque barber, individuellement |
| Horaires, prestations, prix | Réglés par le gérant | Réglés par le barber |
| Clients | Ceux du salon | Ceux du barber (exportables, il les garde s'il part) |
| Ce que voit le gérant | Tous les plannings et le bilan | **Seulement l'occupation des fauteuils** |
| Report vers un collègue | Activable par le gérant | Activable par chaque barber |
| Facturation | Au salon | Au barber |

**Règle juridique** : en mode loueur, le gérant ne doit jamais pouvoir contrôler ou modifier l'agenda, les horaires ou les prix d'un loueur (risque de requalification en salariat). Les permissions doivent l'empêcher techniquement.

Le statut (salarié, apprenti, loueur) se règle **barber par barber**, jamais pour tout le salon : un salon peut être mixte.

### 5.1 Les accès à l'app : 1 personne = 1 lien = 1 app

L'en-tête dit le rôle (« Salon X · gérant », « Karim · barber »). Les onglets dépendent du rôle :

| Rôle | Onglets |
|---|---|
| Gérant | Mon planning (s'il coupe) · Équipe · Salon · Bilan · Réglages |
| Salarié, apprenti | Mon planning · Réglages |
| Loueur | Mon planning · Bilan · Réglages |

- **Gérant** : « Je coupe aussi » (activé par défaut dans un salon où le gérant coupe). Coupé : « Mon planning » disparaît et il n'est plus proposé aux clients ; refusé tant qu'il a des RDV à venir (ils sont affichés). Onglet **Équipe**, deux blocs (un bloc vide est caché) : « Ton équipe » (salariés, apprentis : planning, horaires, prestations, prix, imprévu, accès à l'app) et « Fauteuils loués » (loueurs : **prénom et % d'occupation, rien d'autre**). **Bilan** : total de l'équipe + sa ligne « Toi » ; loueurs : % seulement.
- **Salarié, apprenti** : gère seul ses retards, blocages et imprévus ; voit horaires, prestations et prix en lecture seule ; ne voit ni les autres plannings ni les chiffres du salon ; reçoit son bilan sur WhatsApp.
- **Loueur** : règle tout lui-même (horaires, prestations, prix, report, imprévu). Le gérant ne peut ni voir son planning, ni agir dessus, ni couper son accès, même en appelant l'adresse directement.
- **« Je coupe aussi » et la fiche du gérant** : `salons.manager_barber_id`. **Seul un script Peuks** (`salon:gerant`) relie le gérant à une fiche existante (même salon, jamais un loueur). Depuis l'app, le gérant ne peut qu'activer ou désactiver la fiche déjà reliée, ou en créer une nouvelle.
- **Accès de Karim à l'app** (gérant, salariés et apprentis) : « Envoyer un nouveau lien » (l'ancien ne marche plus) et « Retirer son accès » (téléphone perdu ; les clients peuvent toujours réserver avec lui).
- **« Il ne travaille plus ici »** (gérant, salariés et apprentis) : refusé avec la liste s'il reste des RDV ; sinon plus proposé aux clients, accès coupé, historique gardé, réversible. Son numéro WhatsApp devient un numéro du salon (« Avec qui ? ») ; celui d'un loueur parti ne répond plus.
- **Réservé à Peuks** pour un loueur : lien (`barber:lien`, affiché seulement dans le terminal, jamais dans les logs), statut (`barber:statut`), départ (`barber:depart`).
- Chacun peut renouveler son propre lien (Réglages).

**Style de l'écran** (demandé le 23/12/2026) : sobre et moderne, police Geist, un mode clair et un mode nuit neutres, sélecteur système / clair / nuit, icônes au trait (`src/web/icons.ts`). **Aucun emoji dans l'écran** (les messages WhatsApp ne sont pas concernés). Barre d'onglets collée en bas ; sur iPhone, la barre d'état reste en `default` (en `black-translucent`, la barre du bas flotte).

### 5.2 Tarifs (rien à coder)

Le gérant paie pour lui et ses salariés ; chaque loueur paie pour lui. Un gérant qui n'a que des loueurs et qui ne coupe pas ne paie rien.

---

## 6. Coûts Meta : règles de conception

- Meta facture **chaque message envoyé** par le bot, selon sa catégorie (service, utility, marketing).
- **1 000 messages de service gratuits par numéro et par mois** (doc officielle Meta, vérifiée le 15/12/2026). Depuis le **1er octobre 2026**, les messages de service sont payants dès le 1 001e du mois, au tarif « utility » du pays (même tarif que les modèles utility). Le quota est **par numéro** : avec un numéro par salon, il est partagé par toute l'équipe.
- Les rappels, alertes de retard et propositions de liste d'attente sont des **messages modèles « utility »** (payants, à faire approuver par Meta).
- Objectif : **coût Meta par RDV < 0,04 €.**
- Conséquences pour le code :
  - **Enregistrer chaque message envoyé** avec : numéro, client, RDV lié, catégorie, statut, date. On doit pouvoir calculer le coût par RDV et le nombre de messages par numéro et par mois.
  - Préférer les listes et boutons aux allers-retours de texte.
  - Pas d'accusé de réception inutile (ex. rien après « Je viens »).
  - **Plafond interne de messages du bot par RDV** : `MAX_BOT_MESSAGES_PER_BOOKING_FORM=10` avec le formulaire, `MAX_BOT_MESSAGES_PER_BOOKING=12` avec les boutons. Au-delà, un message **non compris** reçoit un message court qui renvoie vers le barber. Il ne bloque jamais un clic, une demande claire (annuler, déplacer, retard), une confirmation ni un imprévu.
  - **Compteur mensuel** des messages de service par numéro (`npm run couts`), alerte dans `/surveillance` au passage de 800 sur 1 000.
  - **Plafonds de modèles payants par RDV, PAR TYPE** : `MAX_REMINDER_TEMPLATES_PER_BOOKING=1` rappel de la veille, `MAX_MORNING_TEMPLATES_PER_BOOKING=1` message de 10h, `MAX_DELAY_ALERTS_PER_BOOKING=2` alertes de retard. (Remplace l'ancien `MAX_PAID_TEMPLATES_PER_BOOKING=3` : les types ne se mangent plus entre eux.)
    - Les **offres de places libérées** sont comptées à part : `MAX_OFFERS_PER_FREED_SLOT=6` par créneau libéré = **2 vagues de 3**.
    - Plafond atteint : plus de modèle payant pour ce RDV. Message libre possible seulement si la fenêtre de 24 h est ouverte, sinon rien.
    - **Le plafond ne s'applique jamais à l'« Imprévu »** (annulation ou déplacement par le barber), qui passe toujours. Il ne s'applique pas non plus aux réponses à un message du client.
    - Distinct de `MAX_BOT_MESSAGES_PER_BOOKING` (messages de conversation).
    - Le suivi du coût par RDV **sépare modèles payants et messages gratuits** (messages libres dans le quota des 1 000).
  - Aucun message marketing en V1.
    - **Seule exception, voulue par le porteur du projet** : la dernière ligne de « C'est calé ✅ », « Un avis Google aide beaucoup le salon → [lien] ». Pas de message en plus (donc aucun coût Meta), la même phrase pour tous (on ne demande pas d'avis seulement aux clients contents, règle de Google), et seulement si : lien d'avis renseigné, option du salon activée (par défaut), client avec au moins 3 RDV honorés, pas de PS à ce client depuis 60 jours. Jamais sur « C'est changé ». La date du dernier PS est enregistrée (`clients.last_review_ps_at`).

### Fenêtre de 24 h WhatsApp
- **Tout message du client, y compris un clic sur un bouton comme « Je viens », ouvre une fenêtre de 24 h** (chaque message du client la prolonge).
- **Stocker la date du dernier message reçu de chaque client**, **par couple (numéro WhatsApp Peuks, client)**, et sur Instagram **par couple (compte Instagram du barber, client)**. **Jamais par client seul.**
- Avant chaque envoi (alerte de retard, imprévu, place libérée) : fenêtre ouverte → **message libre** ; fenêtre fermée → **modèle utility** (payant). **Ne jamais envoyer un modèle quand un message libre suffit.**
- **Tarification (doc Meta du 15/12/2026)** : le message libre dans la fenêtre n'est gratuit que dans le quota des 1 000 par numéro et par mois ; au-delà, il coûte le même prix qu'un modèle utility. Un modèle utility envoyé dans la fenêtre est lui aussi payant depuis le 1er octobre 2026. Le message libre n'est donc jamais plus cher que le modèle, et gratuit tant que le quota n'est pas épuisé.
- Fenêtre « point d'entrée gratuit » (publicité Click-to-WhatsApp) : à part, jusqu'à 7 jours, tout y est gratuit. Non utilisée en V1.

---

## 7. Données personnelles (RGPD)

- **Aucun vrai client avant que la page de confidentialité soit publiée** (décidé le 25/12/2026). D'ici là, seuls le porteur du projet et son associé utilisent le bot.
- Les numéros et prénoms des clients sont des données personnelles.
- Premier message à un nouveau client : « On garde ton numéro et ton prénom pour tes RDV, et 60 jours les messages que je ne comprends pas. Pour tout effacer, écris SUPPRIMER. »
- **SUPPRIMER** (le mot seul, sans tenir compte des majuscules ni des espaces) : confirmation [Oui, supprimer] [Non], puis RDV à venir annulés, places proposées à la liste d'attente, barber prévenu (sans aucune donnée du client), données effacées, confirmation. Un client n'efface que les siennes. **`npm run client:supprimer`** (à blanc par défaut) fait la même chose.
- Effacé : sa fiche sur tous les numéros Peuks, ses messages non compris, ses **durées** (la sienne et celles mesurées par « Fini »), le **prénom et le numéro saisis à la main**. Les RDV et les messages comptés restent, sans lien avec lui ; les identifiants de message Meta (ils contiennent le numéro) sont remplacés par une empreinte. Toute nouvelle donnée personnelle passe par `src/privacy/erase.ts`.
- Messages non compris : 60 jours, base légale **intérêt légitime** (améliorer le service). Le site (`peuks-site`, page Confidentialité) et le bot doivent dire la même chose.
- Le barber qui saisit un numéro à la main est invité à prévenir son client, qui reçoit la phrase d'information à son premier message au bot.
- **Messages reçus** (décidé le 25/12/2026) : le texte est effacé au bout de **60 jours** ; au-delà on garde seulement la date, le type et le numéro du salon, **12 mois**, pour les coûts, sans lien avec la personne. Tâche quotidienne `purge_quotidienne` (`src/privacy/jobs.ts`), mêmes durées sur la page de confidentialité.
- **OBLIGATOIRE avant le premier vrai client** (décidé le 25/12/2026, pas encore codé) :
  1. **Messages envoyés par le bot** : même règle que les reçus. Texte effacé après 60 jours ; date, type, coût et salon gardés 12 mois. Aujourd'hui le texte envoyé n'est pas enregistré, mais `outbound_messages` garde le lien au client et des identifiants Meta qui contiennent son numéro. Au moment de coder : voir ce que devient le coût par RDV (`appointment_id`).
  2. **Remplir les `[DURÉE DE CONSERVATION]`** de la page de confidentialité pour les autres données (fiche client, RDV, champs saisis à la main) : durées **à décider**, puis purge à coder.
  3. Publier la page de confidentialité.
- Ne jamais logguer le contenu complet des messages en production au-delà du nécessaire. Pas de données perso dans les logs d'erreur.
- Ne jamais envoyer de données clients à un service tiers non prévu.

**À faire valider par l'avocat**
- Base légale « intérêt légitime » pour l'enregistrement des messages non compris (60 jours).
- Les durées : texte des messages 60 jours ; date, type et numéro du salon 12 mois.

---

## 8. Hors V1 (ne pas coder, même si ça semble utile)

Acompte, liste noire, relance des anciens clients, connexion avec Planity ou Booksy, encaissement, messages marketing (sauf le PS avis Google, voir §6), automatisation Snapchat, rappels par SMS.

---

## 9. Feuille de route

| Étape | Contenu | Statut |
|---|---|---|
| 1 | App Meta + numéro de test. Serveur webhook qui reçoit et répond. Base de données complète. Déploiement. | **fait** (13/12/2026) |
| 2 | Calcul des créneaux + réservation 100 % boutons avec récap. Modifier, annuler. Anti double réservation. Fiche du salon, PS avis Google. | **fait** (en simulation, 12/12/2026) |
| 3 | Écran barber (page web mobile) : planning du jour, horaires, bloquer un créneau, boutons de retard. | **fait** (13/12/2026) |
| 4A | File de tâches persistée en base + modèles WhatsApp soumis à Meta + suivi du coût par RDV (messages payants et gratuits, coût par RDV, par numéro et par mois). | **codée** (15/12/2026) — à finir : validation des modèles par Meta (soumis le 15/12/2026), push |
| 4B | Rappels J-1 + liste d'attente à 3. | **codée** (15/12/2026, 306 tests) — migration `0007` appliquée sur Supabase le 16/12/2026 — à finir : push, 1er envoi réel de modèle |
| 4C | Retards (cascade, vérification « T'es à l'heure ? »), retard client, imprévu, notifications au barber par WhatsApp et sur l'écran. Notifications du navigateur : **reporté**. | **codée** (16/12/2026, 436 tests) — migration `0008` appliquée sur Supabase le 16/12/2026 — en ligne le 16/12/2026 — à finir : test sur un vrai téléphone |
| 5 | Bilan du dimanche. | **codée** (16/12/2026) — migration `0009` appliquée sur Supabase le 16/12/2026 — en ligne le 16/12/2026 — à finir : validation des 3 modèles par Meta, 1er bilan réel |
| 5bis | **Report vers un collègue** quand le barber est complet (§4.1), « Avec qui ? » sur un numéro de salon, salutation miroir. | **codée** (23/12/2026, 577 tests) — migration `0010` appliquée sur Supabase le 23/12/2026 — en ligne le 23/12/2026, report testé sur un vrai téléphone (même numéro) — à finir : test du lien `wa.me` et de « Avec qui ? » (2e numéro nécessaire) |
| 5ter | **Les accès de l'app** (§5.1) : une personne, un lien, des onglets par rôle ; app installable sur l'iPhone. | **codée** (23/12/2026, 611 tests) — migration `0011` appliquée sur Supabase le 23/12/2026 — en ligne le 23/12/2026 — Salon de test à jour — à finir : essai sur iPhone |
| 5quater | **Prêt pour le pilote** : RDV à la main, installation d'un salon par fichier, surveillance, effacement d'un client. | **codée** (24/12/2026, 663 tests) — migration `0012` appliquée sur Supabase le 24/12/2026 — en ligne le 24/12/2026 |
| 5quinquies | **Mesure avant l'IA** (§4.8bis) et mot SUPPRIMER (§7). | **codée** (24/12/2026, 680 tests) — migration `0013` appliquée sur Supabase le 24/12/2026 — en ligne le 25/12/2026, testée sur un vrai téléphone le 25/12/2026 — avant le premier vrai client : §7 |
| 5sexies | **Zoom de l'écran, créneaux, durées** (demandé le 24/12/2026). | les 3 lots **codés** (25/12/2026) — migrations `0014` et `0015` appliquées sur Supabase le 25/12/2026 — en ligne le 25/12/2026 — à finir : essai sur un vrai téléphone |
| 5septies | **Réservation en 2 messages** : formulaire WhatsApp, boutons en secours, compteur mensuel. | **codée** (25/12/2026) — migration `0018` appliquée sur Supabase le 25/12/2026 — pas en ligne — à finir : essai sur iPhone et Android |
| 6 | Option Instagram + tri IA « demande de RDV ou message perso ». Puis dépôt de l'App Review Instagram. | à faire |
| 7 | IA : texte libre et vocaux, filtre anti-perso. | à faire |

**Ordre** (pilote sur WhatsApp, Snap ou téléphone) : 4A → 4B → 4C → 5 (bilan du dimanche) → 5bis (report vers un collègue) → 5quater (pilote) → 5sexies (zoom, créneaux, durées) → 5septies (formulaire) → 6 (Instagram + tri IA) → dépôt App Review Instagram → 7.

**Ne travaille que sur l'étape en cours.** Mets à jour le statut de ce tableau à la fin de chaque étape.

**Étape 1 terminée le 13/12/2026** : bot déployé sur Railway, `WHATSAPP_DRY_RUN=false`, vrai message reçu et vraie réponse reçue sur un téléphone (numéro de test Meta). L'étape 2 a été faite en parallèle, en simulation ; il reste à la rejouer avec un vrai téléphone (voir « Ce qui reste », point 2).

### Étape 3 : ce qui est fait (13/12/2026, en ligne)
- Accès par **lien secret personnel** (`/b/<code>`, empreinte SHA-256 en base, session signée 30 jours). Couper un lien ferme aussitôt ses sessions. Le gérant coupe / recrée les liens de ses salariés et le sien ; ceux d'un loueur seulement par `npm run access:link`.
- **Permissions** (`src/web/permissions.ts`, testées) : le gérant ne voit d'un loueur que l'occupation du fauteuil ; un salarié gère sa journée mais pas ses horaires ni ses prix ; un loueur règle tout chez lui, fiche comprise (colonnes de `barbers`, utilisées par le bot).
- Planning du jour, **retards** (cascade, trou qui absorbe, seuil > 10 min, jamais « viens plus tôt » imposé), **imprévu** (plage fermée tout de suite, RDV annulé seulement quand le barber coche « prévenu »), bloquer (refusé s'il y a un RDV), venu / lapin (compteurs `honored_count` / `no_show_count`).
- Pas d'envoi WhatsApp depuis l'écran : bouton « Ouvrir WhatsApp » (lien `wa.me`, message pré-rempli de `fr.ts`) + case « prévenu ».
- **Notifications au barber : tranché** → écran web d'abord, WhatsApp en secours. Les notifications du navigateur sont **reportées** (décidé le 16/12/2026).
- Migration `0005_ecran_barber` **appliquée sur Supabase le 13/12/2026** (table `access_links` avec RLS, colonnes vérifiées). 183 tests (`npm test`).
- **En ligne et testé sur un vrai téléphone le 13/12/2026** : `SESSION_SECRET` et `PUBLIC_BASE_URL` sur Railway, lien du gérant de « Salon de test » créé (`npm run access:link -- --gerant`).

### Étape 4A : ce qui est fait (15/12/2026, code et tests, pas encore en ligne)
- **File de tâches** (`src/jobs/`, table `jobs`) : le worker tourne dans le service web, prend les tâches dues avec `FOR UPDATE SKIP LOCKED`, reprend une tâche « en cours » abandonnée depuis 5 min, réessaie après 1, 5, 30 puis 120 min, puis « echec » loggué. Une tâche liée à un RDV annulé ou déplacé est « ignorée ». Horloge injectée partout (`src/clock.ts`).
- **Les webhooks passent par la file** : enregistrés avant la réponse 200 (500 si la base ne répond pas, Meta renverra), traités par le worker, texte du client effacé de la tâche une fois traitée. Une réponse déjà partie ne repart pas si le traitement est rejoué (clé d'envoi `reply:<wamid>:<n>`).
- **Envoi intelligent** (`src/whatsapp/sender.ts`, `smartSend`) : fenêtre de 24 h du couple (numéro Peuks, contact) avec 10 min de marge ; libre si ouverte, modèle sinon ; plafonds par type et par RDV (rappel, message de 10h, alertes) ; offres de places libérées comptées par créneau (`MAX_OFFERS_PER_FREED_SLOT`) ; imprévu, réponses et messages au barber jamais plafonnés ; clé d'envoi unique (une tâche rejouée n'envoie rien de plus ; refus net de Meta → la clé est libérée pour la tentative suivante ; erreur réseau → gardée, dans le doute on n'envoie pas deux fois).
- **Numéro perso du barber** : jamais créé comme client (fenêtre notée dans `barber_windows`, pas de menu) ; jamais destinataire d'un envoi « client ».
- **7 modèles utility** (`modeles` dans `fr.ts`, `src/whatsapp/templates.ts`) : rappel de la veille, message de 10h, alerte de retard, place libérée, imprévu, « T'es à l'heure ? », retard d'un client (au barber). La « décision sur le retard d'un client » part en message libre (le client vient d'écrire). Meta refuse un texte qui commence ou finit par une variable, **même suivie d'un point** (« … à {{heure}}. » refusé le 15/12/2026) : « Info retard : », « Désolé, », « Retard client : » en tête, « Désolé pour l'attente ! » et « réponds en un clic. » en fin. **Les 7 modèles sont soumis le 15/12/2026** sur le compte WhatsApp de l'app (ID `1701518394970956`, celui de « Configuration de l'API » ; l'ID affiché dans les paramètres du portefeuille, `4673644842781772`, est refusé par l'API des modèles), tous en UTILITY, en attente de validation. `npm run meta:templates -- verifier | soumettre | statut` ; un modèle reclassé en marketing est signalé, jamais accepté. Meta ne permet plus de refuser une reclassification : demander une revue dans Business Support Home (60 jours) ou corriger le texte.
- **Coût** : `pricing.type` des statuts Meta est la source de vérité (`regular` = payant, `free_…` = gratuit, `subtype = free_tier` = quota des 1 000) ; enregistré même si les statuts arrivent dans le désordre. Tarifs dans `META_PRICE_*_EUR`. `npm run couts` (par numéro, par RDV, coût par RDV pris). `npm run simulate -- statut dernier --pricing utility`.
- Migration `0006_file_de_taches_et_couts` (tables `jobs`, `barber_windows` avec RLS ; colonnes de facturation, raison, clé d'envoi sur `outbound_messages`), **appliquée sur Supabase le 15/12/2026** (tables et colonnes vérifiées) ; `npm run db:check-skip-locked` OK sur Supabase le 15/12/2026. 236 tests (`npm test`).
- **À vérifier au 1er envoi réel de modèle (4B)** : le format du payload des boutons « quick_reply » à l'envoi n'est pas écrit en clair dans la doc Meta du 15/12/2026 (format connu de l'API utilisé).
- **Tranché en 4B** : plafonds par type (1 rappel, 1 message de 10h, 2 alertes), plus de plafond commun.

**Pour finir l'étape 4A** : pousser le code (la migration est déjà en base), attendre la validation des modèles (`npm run meta:templates -- statut`), **ajouter un moyen de paiement au compte WhatsApp avant 4B** (aucun le 15/12/2026). Railway : « Serverless » vérifié désactivé le 15/12/2026 (le worker ne se met jamais en veille).

### Étape 4B : ce qui est fait (15/12/2026, code et tests, pas encore en ligne)
- `src/reminders/` : règles (`rules.ts`), tâches (`jobs.ts` : `rappel_veille`, `message_matin`, `liberation_matin`, `marquer_honore`), ids des boutons (`ids.ts`). `src/waitlist/` : inscriptions (`entries.ts`), offres et clic « Je la prends » (`offers.ts`).
- Écran barber : pastille ✔ confirmé / ● non confirmé, bouton « Lapin » (jusqu'à 24 h après), liste d'attente de ses plages (le gérant ne voit jamais celle d'un loueur).
- `npm run simulate -- viens | annule | prends | rappeler`.
- Migration `0007_rappels_et_liste_attente` (table `waitlist_offers` avec RLS, colonnes `salons.reminder_time` et `salons.morning_message_time`) : **appliquée sur Supabase le 16/12/2026** (table, RLS et colonnes vérifiées).
- Limites connues : avec « peu importe le barber », le RDV est chez un autre barber que celui du numéro du client (pas visible dans « Modifier / Annuler » de ce numéro) ; le créneau offert est l'heure exacte du RDV libéré ; les heures du salon sont lues à la planification.

### Étape 4C : ce qui est fait (16/12/2026, en ligne)
- **Cascade** (`src/agenda/delays.ts`) : à chaque clic on enregistre le RDV « en cours ou prochain » d'après les heures **décalées** (l'ancre). Bug corrigé : elle regardait les heures prévues, le retard retombait à 0 alors qu'un client attendait encore (test de non-régression : 14h et 14h30, +60 puis +10 à 15h10).
- **Alertes aux clients** (`src/delays/alerts.ts`) : parties par la file de tâches après `DELAY_GROUPING_SECONDS=120` (+10 puis +10 = un message), seulement au-delà de 10 min **par rapport à la dernière heure donnée**. « Tu peux venir à … si t'es dispo » : une fois, en message libre seulement, jamais en modèle payant. Si l'envoi rate, « Ouvrir WhatsApp » revient sur l'écran.
- **Page publique** `/r/<code>` (`src/web/public.ts`) : lien secret par RDV, ajouté à « C'est calé », relue toutes les 30 s, aucune donnée personnelle.
- **« T'es à l'heure ? »** (`src/delays/checkin.ts`) : tâche toutes les 10 min ; seulement ses jours (ven. et sam. par défaut), dans ses horaires, avec un RDV qui commence dans l'heure qui vient, sans clic de retard ni question depuis 2 h. Numéro perso, jours et marche / arrêt : Réglages, onglet « Retards ».
- **Retard d'un client** (`src/delays/client-late.ts`) : ligne « Je suis en retard » (RDV du jour) ou mot « retard » → 5 / 10 / 15 min + ; le barber décide sur WhatsApp ou sur son écran. « Après le suivant » : le suivant garde son heure. « Il reprend RDV » : annulation par le barber, pas d'annulation tardive, compteur à part `clients.late_rebook_count`. Sans réponse en `CLIENT_LATE_TIMEOUT_MINUTES=5` : place gardée, les boutons ne font plus rien.
- **Imprévu** (`src/imprevu/`) : plage ou journée, liste des RDV à confirmer, puis annulation et message à chaque client. Fenêtre ouverte : [Prendre avec <collègue>] (report activé des deux côtés) [Autre jour] [J'annule] ; fenêtre fermée : modèle « Reprendre RDV », puis les mêmes choix. Jamais plafonné. **Sur l'agenda d'un loueur, seul le loueur peut le déclencher** (`canDeclareImprevu`, testé). Remplace l'ancien parcours de l'étape 3 (le RDV n'attend plus la case « prévenu » pour être annulé).
- `npm run simulate -- retard | alertes | page | verif | barber | retard-client | delai | imprevu`.
- Migration `0008_retards_et_imprevu` (colonnes seulement, pas de nouvelle table) : **appliquée sur Supabase le 16/12/2026** (12 colonnes et 3 contraintes vérifiées).
- **À vérifier sur un vrai téléphone** : les boutons des modèles « T'es à l'heure ? », « retard client » et « imprévu » (format du payload « quick_reply », voir 4A).
- Limite connue : un RDV pris chez un collègue après un imprévu ne se modifie pas depuis le numéro du 1er barber (même limite que « peu importe le barber » en 4B).

### Étape 5 : ce qui est fait (16/12/2026, en ligne)
- `src/summary/` : bornes de la semaine (`period.ts`), chiffres (`figures.ts`), messages et tâches (`job.ts` : `bilan_passage` toutes les 10 min, `bilan_envoi` une fois par salon et par semaine). Serveur en panne : rattrapage jusqu'à 15 h après l'heure d'envoi, ensuite le bilan de la semaine ne part plus.
- 3 modèles utility : `peuks_bilan_semaine`, `peuks_bilan_gerant` (avec la ligne « Toi »), `peuks_bilan_fauteuils`. **Soumis le 16/12/2026**, classés UTILITY, en attente de validation. Les 7 modèles précédents sont approuvés.
- Écran du gérant, onglet « Bilan » : son WhatsApp perso et l'heure d'envoi.
- `npm run couts` : coût Meta par salon, semaine dernière et semaine en cours. `npm run simulate -- bilan` : bilan de la semaine en cours, tout de suite.
- Migration `0009_bilan_du_dimanche` (table `manager_windows` avec RLS, colonnes `salons.summary_time` et `appointments.no_show_at`) : **appliquée sur Supabase le 16/12/2026** (table, RLS, colonnes et contrainte vérifiées).
- Limites connues : dans un salon sans numéro de salon ni numéro de salarié, le message au gérant part du numéro d'un loueur (compté dans le quota de ce numéro). Les lapins posés avant la migration sont comptés à l'heure du RDV.

### Étape 5bis : ce qui est fait (23/12/2026, en ligne)
- **Report** (`src/referral/`, `src/agenda/team.ts`) : dans la liste des jours, « Luffy complet · Yanis dispo » ; créneaux de 2 collègues au plus (premier créneau libre d'abord) à leur prix, avec « 🔔 Préviens-moi » (ce barber seul) et « Autre jour ». Même prestation = même nom. Pas de collègue en imprévu ou congé ce jour-là. Réglages et disponibilité revérifiés au « Oui ».
- **Autre numéro** : bouton « Écrire à Yanis » (lien `wa.me`, code `RDV-XXXX`, 30 min, une seule fois). Rien n'est créé chez le collègue avant que le client lui écrive. Un loueur sans numéro n'est pas proposé.
- **Réglages** : gérant → écran Salon, onglet « Équipe » ; loueur → deux cases « envoyer » / « recevoir » (lui seul, testé).
- **« Avec qui ? »** (numéro de salon) : salariés et apprentis seulement (un loueur a son numéro) ; le « dernier barber » est celui de son dernier RDV non annulé ; « absent aujourd'hui » si congé ou imprévu toute la journée.
- « Modifier / Annuler » montre tous les RDV pris sur ce numéro, y compris chez un collègue.
- Suivi : « reporté depuis Luffy » sur le planning du collègue, compté dans le bilan de Luffy.
- `npm run simulate -- collegue [numero] | complet | lien | collegue retirer` (voir README).
- Migration `0010_report_collegue` (table `referral_codes` avec RLS ; colonnes sur `appointments`, `barbers`, `clients`, `conversations`) : **appliquée sur Supabase le 23/12/2026** (table, RLS, colonnes et 7 clés étrangères vérifiées).
- Limites connues : un RDV pris par le lien `wa.me` se modifie depuis le numéro du collègue, pas depuis le premier ; les anciens RDV ne sont pas comptés comme reportés.

**Panne du 23/12/2026, corrigée** : après un parcours, le barber choisi (et « Peu importe ») restait en mémoire ; une fois le collègue retiré, le bot répondait « pas encore ouverts ». Toute nouvelle colonne de `conversations` doit être remise à zéro par `EMPTY_FLOW` (le typage l'impose).

**Testé sur un vrai téléphone le 23/12/2026** : report sur le même numéro (RDV chez le collègue de démo, « reporté depuis Karim », puis annulé). Pas encore : lien `wa.me`, « Avec qui ? », loueurs.

### Étape 5ter : les accès (23/12/2026, en ligne)
- Règles : §5.1. Code : `src/agenda/staff.ts` (« Je coupe aussi », départ, liaison, statut), `src/web/` (droits, onglets, écrans), `scripts/barber.ts`, `scripts/salon-test-acces.ts`.
- Migration `0011_gerant_barber` (une colonne, `salons.manager_barber_id`) : **appliquée sur Supabase le 23/12/2026** (colonne, clé étrangère et RLS vérifiés).
- Salon de test : **appliqué le 23/12/2026** (`npm run salon:test-acces -- --appliquer`) : Yanis gérant qui coupe, Karim salarié. Report coupé : sur le numéro de Karim, les clients ne voient pas Yanis.
- **App iPhone** : manifest + icône, nom « Peuks », plein écran, aide « Sur l'écran d'accueil » une fois connecté. Depuis iOS 17.2, Safari recopie le cookie de connexion dans l'app au moment de l'ajout ; ensuite les deux sont séparés. Sinon (iOS plus ancien, session expirée) on **colle son lien** sur l'écran de connexion, sans réinstaller. L'adresse de l'icône ne contient aucun secret. Session de 30 jours, renouvelée à chaque ouverture, revérifiée en base à chaque page. **À vérifier sur un vrai iPhone.**
- Limites connues : passer un loueur en salarié donne au gérant accès à son historique ; un « Oui » client validé pendant le clic « Il ne travaille plus ici » peut passer ; un salon pas encore relié n'a pas « Mon planning » pour le gérant.

### Étape 5quater : prêt pour le pilote (24/12/2026, en ligne)
- **RDV à la main** (§4.1) : `src/agenda/manual.ts`, écrans « Nouveau RDV » et « Déplacer ou annuler » (réservés aux RDV saisis à la main). Un client qui écrit ensuite avec le numéro saisi est relié à son RDV.
- **Déplacé ou annulé par le barber** : message 2 min après (`src/agenda/barber-change.ts`). Fenêtre ouverte : message libre ; fermée : annulation = modèle `peuks_imprevu`, déplacement = « À prévenir toi-même ». L'annulation libère le créneau pour la liste d'attente, le déplacement reprogramme le rappel. **À soumettre si voulu** : modèle utility `peuks_rdv_deplace` (« Info RDV : {{barber}} a déplacé ton RDV du {{ancien}} au {{nouveau}}. Si ça ne te va pas, tu peux le changer ici. », boutons [Modifier] [Annuler]).
- **Installation** : `npm run salon:installer -- salons/<nom>.json` (voir README) : à blanc par défaut, n'ajoute que ce qui manque, `--remplacer horaires|prix` avec confirmation. Les fichiers `salons/*.json` ne sont pas versionnés.
- **Surveillance** : `/surveillance` répond « ok » (200) ou « erreur » (503), à faire surveiller par UptimeRobot ; détail avec `npm run alertes`. Base, file bloquée, token, paiement ou compte Meta : tout de suite ; autres refus : 3 destinataires différents en 1 h ; tâche abandonnée : pendant 1 h (sauf si la cause est un refus de Meta, déjà compté).
- Un barber garde toujours au moins une prestation active (sinon « RDV pas encore ouverts »).
- Migration `0012_rdv_a_la_main` (5 colonnes sur `appointments`) : **appliquée sur Supabase le 24/12/2026** (colonnes et RLS vérifiés).
- Limites connues : un RDV déplacé dont le rappel payant est déjà parti n'en reçoit pas de second en modèle ; pas de vérification sur un vrai iPhone.

**Prochaine étape : l'étape 6. Restent aussi : finir 4C (test sur un vrai téléphone), vérifier le 1er bilan réel, puis l'étape 6.**

### Étape 5quinquies : mesure avant l'IA et SUPPRIMER (24/12/2026)
- Code : `src/incompris/`, `src/privacy/` ; règles §4.8bis et §7. Migration `0013_messages_incompris_et_effacement` (table `misunderstood_messages` avec RLS, `appointments.client_erased_at`, `conversations.vocal_noticed` / `photo_noticed`) : **appliquée sur Supabase le 24/12/2026** (table, contraintes, colonnes et RLS vérifiés).
- **Mise en ligne** (décidé le 25/12/2026) : le bot maintenant, le site suivra. **Aucun vrai client avant que la page de confidentialité soit publiée** (§7). Chaque étape avec l'accord du porteur du projet.
- Modèle utility **`peuks_rdv_annule`** : dans `meta:templates`, **pas soumis** ; le porteur du projet l'enverra avec les autres sur le vrai compte WhatsApp. En attendant, le barber voit l'annulation sur son écran.
- Limites : un contact exclu par le barber n'a pas de réponse à SUPPRIMER (passer par `client:supprimer`) ; sur Instagram, à faire à l'étape 6.

**Testé sur un vrai téléphone le 25/12/2026** (numéro de test) : vocal (une seule réponse), photo, texte libre avec numéro masqué, réservation, SUPPRIMER « Non » puis « Oui », carte « Annulé par le client » chez le barber, nouvelle phrase d'information ; effacement vérifié en base. Pas testé : vocal ou photo sur un numéro habituel, message au numéro perso du barber.

### Étape 5sexies : zoom, créneaux, durées (en ligne le 25/12/2026)
- **Lot 1, zoom** : plus de pincement ni de double appui sur les écrans connectés ; la page de retard et les pages publiques gardent le zoom ; texte 13 px minimum. `npm run essai` pour voir l'écran sur un téléphone, sans toucher à la production. Essayé par le porteur du projet le 25/12/2026.
- **Lot 2, créneaux** : règles en §4.2. Une liste complète fait plus de pages qu'avant (journée vide : 4 au lieu de 2). Créneaux proposés après un blocage retiré : sans chevauchement. Cascade des retards inchangée : un planning plus serré absorbe moins, donc un peu plus d'alertes payantes. Migration `0014_pas_de_15_minutes` (défaut 15 min, et les barbers restés à 30 passent à 15) : **appliquée sur Supabase le 25/12/2026** (2 barbers passés à 15 min).
- **Lot 3, durées** : règles en §4.2bis. Écran : « Fini » et « Durée pour <prénom> » sur la carte du RDV, « Durées à revoir » sur le planning et dans Réglages > Prestations, « Suppléments » sous les prestations. Fichier d'installation : clé `supplements` par barber. Migration `0015_durees_et_supplements` (tables `supplements` et `client_durations` avec RLS, colonnes sur `appointments` et `services`) : **appliquée sur Supabase le 25/12/2026** (tables, RLS et 7 colonnes vérifiées).
- Limites connues : un RDV avec supplément replacé chez un collègue après un imprévu perd le supplément ; la durée d'un client est liée à sa fiche sur un numéro (salon et numéro perso du barber : deux fiches) ; « le barber était en retard » est lu au moment du clic « Fini ».

### Réservation en 2 messages : le formulaire WhatsApp (codé le 25/12/2026, branche `reservation-2-messages`, pas en ligne)
- Message 1 : salutation + « Prendre RDV » ; message 2 : « C'est calé ✅ ». **Un test échoue au-delà de 2.** Écrans `src/flows/form.ts`, logique `booking.ts` (mêmes fonctions de créneaux, durées et report que les boutons), jeton `session.ts`, message de fin `after.ts`. `npm run formulaire:essai` garde des données inventées.
- **Interrupteur par salon** (`salons.booking_form_enabled`, coupé par défaut) : `npm run formulaire` publie, active ou revient aux boutons (README).
- Habitué : « Comme d'habitude ? » → heure → récap. Un client qui a un RDV : déplacer, annuler, ou en prendre un autre. « annuler », « déplacer » et « retard » écrits ouvrent directement le bon écran. « J'annule » d'un rappel ne change pas.
- « Confirmer » : créneau revérifié, repris par la contrainte d'exclusion ; pris → d'autres heures ; double appui → un seul RDV.
- **Secours, les boutons actuels** : le client écrit BOUTONS (24 h) ; Meta refuse (ce client tout de suite, tout le numéro 30 min si 3 clients ou un refus général) ; 3 réponses de suite à 3 s ou plus, ou en erreur (15 min). Refus et lenteur sont dans `/surveillance`.
- **Jeton** : lié au client et au numéro, 23 h, une seule action, seule son empreinte est en base. Effacé par SUPPRIMER ; lien au client coupé après 60 jours, ligne effacée après 12 mois.
- `prefilledForm({ barberId, serviceId, day })` ouvre le formulaire déjà rempli, sur les heures : pour l'étape 7.
- Migration `0018_formulaire_reservation` (tables `flow_sessions` et `salon_logos` avec RLS, colonnes `clients.buttons_until`, `salons.booking_form_enabled`, `whatsapp_numbers.flow_id`) : **appliquée sur Supabase le 25/12/2026** (tables, RLS, colonnes, contraintes et index vérifiés). Tant que cette branche n’est pas dans `main`, **ne pas créer d’autre migration `0018` sur `main`**.
- Temps de réponse avec la vraie base (25/12/2026, depuis le PC, à 11 ms de Supabase, transaction annulée) : 130 à 170 ms par écran, 325 ms au « Confirmer », 375 ms au pire. À relire dans les journaux de Railway après la mise en ligne.
- **Reste** : essai sur iPhone et Android (jamais fait), mise en ligne.
- Limites : « Infos du salon » n'est pas dans le formulaire (écrire BOUTONS) ; chez un collègue qui a son propre numéro, on reçoit un lien pour lui écrire au lieu de « C'est calé ».
- Règles : barber (caché s'il est seul) et prestation, suppléments seulement si le barber en a ; jours en boutons, heures par Matin / Après-midi / Soir, 10 au plus puis « Toutes les heures » ; **jour complet toujours cliquable** (liste d'attente) ; « plus que N places » à partir de 3, jamais le nombre de créneaux ; un seul bouton « Confirmer ».
- Limites de Meta : un choix grisé n'est plus cliquable (d'où « · complet ») ; les boutons courts sont à choix multiple, donc chaque appui passe par le serveur, qui n'en garde qu'un ; « (facultatif) » est ajouté par Meta à côté de Matin, Après-midi, Soir.
- Parcouru dans l'aperçu web de Meta, clair et sombre. Serveur seul : 1 à 8 ms, sans la base.
- **Envoi vers 2 téléphones refusé par Meta le 25/12/2026 : erreur 139000 « Blocked by Integrity »** (blocage du compte ; doc Meta : contacter le support). Rendu sur iPhone et Android **pas confirmé**. Meta signale aussi un problème de moyen de paiement (141006) ; lien avec le refus pas établi.

### Âge minimum et moyens de paiement retirés (en ligne le 25/12/2026)
- L'âge minimum n'existe plus (les prestations « enfant » restent). Paiement : « CB » et « Espèces » seulement (`src/agenda/payment.ts`, contrainte en base).
- Migration `0016_paiement_cb_especes` : **appliquée sur Supabase le 25/12/2026** (données et contraintes vérifiées). À finir : essai sur iPhone.
- Migration `0017_sans_age_minimum` (suppression des deux colonnes de l’âge) : **appliquée sur Supabase le 25/12/2026**, après la mise en ligne. Une branche partie d’avant doit reprendre `main` avant de lancer quoi que ce soit sur Supabase.

### Étape 2 : ce qui est fait (12/12/2026)
- Parcours 100 % boutons et listes : 1er message avec les prestations (ou menu puis prestations s'il y en a trop) → jour → créneau (pages « Plus tard ▸ » / « ◂ Plus tôt ») → récap [Oui] [Changer] → « C'est calé ✅ ». Le RDV n'est écrit qu'au « Oui ». Modifier (même RDV déplacé) et annuler (avec confirmation).
- Anti double réservation : contrainte d'exclusion Postgres + code unique dans le bouton « Oui » (double clic, vieux récap).
- Mémoire du parcours en base (survit à un redémarrage), relance unique en cas de texte libre, plafond `MAX_BOT_MESSAGES_PER_BOOKING`.
- Réglages par barber (écart entre créneaux, délai minimum), adresse du salon, fiche du salon (« ℹ️ Infos du salon »), PS avis Google (§6).
- Phrase RGPD : « Pour les effacer, dis-le à <barber>. »
- 140 tests automatiques (`npm test`), dont la pause du vendredi.
- Supabase : migrations `0000` à `0004` appliquées ; agenda et fiche de démo de Karim installés (`npm run db:seed-agenda`). La checklist du README a été déroulée sur Supabase **avant** les ajouts fiche / PS / « ◂ Plus tôt » (clients et RDV de test supprimés ensuite).

### Ce qui reste
**1. Pour finir l'étape 1 : tout est fait**
- ✅ **Déploiement sur Railway** (service web + variables d'environnement) : fait le 13/12/2026.
- ✅ **Token d'accès Meta permanent** (utilisateur système `fade-bot`) : fait le 13/12/2026 (`npm run meta:check` OK).
- ✅ **Webhook validé par Meta** (URL Railway `/webhook`, abonné à `messages`) et **vrai message reçu** depuis un téléphone, traité en simulation : fait le 13/12/2026.
- ✅ **Vrai test d'envoi** (`WHATSAPP_DRY_RUN=false` sur Railway, téléphone déclaré comme destinataire du numéro de test, 5 au maximum) : le bot a répondu sur le téléphone le 13/12/2026. Ce test a révélé un défaut corrigé dans `2ac2823` : un message refusé par Meta bloquait le client dans le silence.
- Attention : le token Meta (`WHATSAPP_ACCESS_TOKEN`) et le verify token (`WHATSAPP_VERIFY_TOKEN`) sont deux valeurs différentes ; le 13/12/2026, l'un avait écrasé l'autre (erreur « Authentication Error »). `npm run meta:check` vérifie le token.

**2. Pour sortir l'étape 2 de la simulation** (après l'étape 1)
- Rejouer la checklist du README avec un vrai téléphone (numéro de test Meta : 5 numéros déclarés au maximum) et vérifier le rendu réel des listes et des boutons.
- Rejouer en simulation, sur Supabase, les ajouts fiche du salon, PS avis et « ◂ Plus tôt » (pour l'instant couverts seulement par les tests).
- Salon pilote : saisir ses vrais horaires (pauses comprises), prestations, fiche et lien d'avis Google, en suivant la checklist d'installation (§11). Aujourd'hui, seul le seed de démo existe (`npm run db:seed-agenda`, qui réinstalle l'agenda de Karim) : la saisie viendra avec l'écran barber (étape 3), ou un petit script d'installation à prévoir si le pilote démarre avant.

**3. Points techniques notés pour les étapes suivantes** : voir la liste ci-dessous.

### Points techniques à régler plus tard
- **Fait le 16/12/2026 — pages qui chargeaient sans fin** : sur le pooler Supabase « transaction », ne jamais laisser postgres.js empiler deux requêtes sur une connexion (`max_pipeline: 1` dans `src/db/client.ts`, testé). Sans ça, une requête peut ne jamais finir et la connexion est perdue jusqu'au redémarrage.
- **Fait à l'étape 4A — file de tâches** : les webhooks sont enregistrés en base avant le 200 et traités par le worker (plus de message perdu au redémarrage).
- **Plus tard — ménage de la table `jobs`** : les tâches terminées restent (payload vidé pour les webhooks) ; prévoir une purge des tâches « fait / ignore » de plus de 30 jours.
- **Fait à l'étape 3** : réglages des créneaux, fiche du salon et fiche du loueur modifiables sur l'écran (noms de prestation limités à 24 caractères).
- **Bloquer un créneau** (fait à l'étape 3) : refusé s'il y a un RDV, avec renvoi vers « Imprévu ». Petite fenêtre de course restante : un client qui valide son « Oui » pendant le clic « Bloquer » (les blocages ne sont pas dans la contrainte d'exclusion).
- **Fait à l'étape 4B — RDV honorés automatiquement** : 24 h après l'heure du RDV, sauf lapin (tâche `marquer_honore`).
- **Fait à l'étape 5bis — numéro unique du salon (« Avec qui ? »)**.
- **Étape 7 — texte libre hors parcours** : aujourd'hui tout texte reçu quand rien n'est en cours renvoie le 1er message (même « merci »). Le filtre anti-perso de l'étape 7 devra trier.
- **Étape 7 — questions écrites** (« c'est où ? », « vous prenez la CB ? », « vous coupez les enfants ? ») : l'IA y répondra **à partir de la fiche du salon uniquement**, en **un seul message**, court, sans bavardage. Si la réponse n'est pas dans la fiche, elle n'invente rien : dans le doute, le bot ne répond pas et laisse le barber répondre (§4.8). Pour un barber loueur : adresse et accès du salon, plus sa propre fiche.
- **Étapes 3 et 4 — notifications au barber** (« Sami a 10 min de retard », etc.). Un message WhatsApp envoyé par le bot au numéro perso du barber est facturé par Meta, et hors fenêtre de 24 h il exige un modèle approuvé. **Tranché à l'étape 3** : écran web d'abord, WhatsApp en secours. Notifications du navigateur : **reporté** (16/12/2026).

---

## 10. Façon de travailler

- **Avant de coder** : propose un plan court et attends la validation.
- **Une étape à la fois.** Petits commits clairs, en français.
- **Tests automatiques obligatoires** pour : signature du webhook, idempotence, calcul des créneaux, double réservation, cascade des retards, règles de rappel, liste d'attente.
- Quand une action doit être faite par un humain (console Meta, Supabase, Railway), **donne des instructions pas à pas, une à la fois**, et attends la confirmation ou la valeur demandée avant de continuer.
- Quand tu n'es pas sûr d'un comportement de l'API Meta, **va lire la documentation officielle** au lieu de supposer.
- Les textes envoyés aux clients sont centralisés dans un seul fichier (`src/messages/fr.ts`) pour être relus et modifiés facilement.
- Explique tes choix simplement : le porteur du projet n'est pas développeur à plein temps.

---

## 11. Checklist d'installation d'un salon

À dérouler avec le gérant (mode salon) ou avec chaque barber (mode loueur), avant de brancher le bot.

Les points 1 à 3, les fiches et les liens d'accès se font d'un coup avec `npm run salon:installer -- salons/<nom>.json`.

1. **Numéro WhatsApp de chaque barber** : numéro pro en coexistence ou SIM dédiée, branché sur son barber.
2. **Plages horaires par jour, pauses incluses** : une plage par morceau de journée (ex. mardi 10h-13h et 14h-19h). **Vendredi : prévoir la pause de la prière** (ex. 10h-12h30 et 14h-19h). Aucun créneau n'est proposé pendant une pause, et une prestation qui déborderait dessus n'est pas proposée (testé). Noter aussi les jours off et les congés déjà prévus.
3. **Prestations** : nom court (24 caractères visibles dans les listes WhatsApp), durée, prix.
4. **Fiche du salon** (ligne « ℹ️ Infos du salon » du 1er menu) : adresse et accès (métro, étage, code), moyens de paiement (« CB », « Espèces » ou les deux, rien d'autre), tarifs affichés, règle en cas de retard. Tout est optionnel ; seuls les champs remplis s'affichent. En mode loueur, tarifs, paiement et retard sont ceux du loueur, pas ceux du salon.
5. **Lien d'avis Google** du salon (lien « demander des avis » de sa fiche Google). Il sert au PS de « C'est calé » (voir §6) ; le PS peut être désactivé pour le salon.
6. **Raccourci « rdv »** que le barber tape pour envoyer son lien WhatsApp (`https://wa.me/<numéro>`) avec une phrase courte :
   - dans les **réponses enregistrées d'Instagram** ;
   - dans les **réponses rapides de WhatsApp Business** (numéro perso ou ancien numéro pro du barber).
   C'est le barber qui envoie, à la main : aucune automatisation sur Instagram (§8).
7. **Lien WhatsApp dans les profils Snap et Insta** du salon et de chaque barber.
8. **Accès à l'app** : si le gérant coupe, relier sa fiche (`npm run salon:gerant -- --salon "…" --barber …`) ; envoyer le lien du gérant (`npm run access:link -- --gerant --salon "…"`) et celui de chaque loueur (`npm run barber:lien -- --barber …`) ; les salariés reçoivent le leur depuis l'écran du gérant. Sur iPhone : ouvrir le lien dans **Safari**, puis Partager → « Sur l'écran d'accueil ».
