# CLAUDE.md — Projet Fade (Memolyou)

Ce fichier est le cahier des charges permanent du projet. Lis-le en entier avant chaque tâche.
Si une demande contredit une règle de ce fichier, signale-le avant d'écrire du code.

---

## 1. Le produit en une phrase

Fade est un bot WhatsApp pour barbershops : **chaque barber a son propre numéro WhatsApp** sur lequel
le bot prend les RDV (texte, boutons, vocaux), envoie les rappels, re-remplit les créneaux annulés
via une liste d'attente, et prévient les clients quand le barber a du retard.

- Équipe / marque : **Memolyou**. Société porteuse : **NEW Life SAS**.
- Nom du produit : **Fade** (provisoire).
- Cible V1 : salons de 2 à 5 barbers, coupe entre 15 et 30 €, au moins 50 % de l'activité sur RDV, RDV pris aujourd'hui sur Snap ou WhatsApp, sans Planity ni Booksy.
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
- IA (étape 5 seulement) : API Claude pour comprendre le texte libre ; API de transcription pour les vocaux.
- Version de l'API Graph de Meta : variable d'environnement `GRAPH_API_VERSION`. Vérifier la version courante dans la documentation officielle de Meta, ne pas la deviner.

Configuration uniquement par variables d'environnement. Maintenir un `.env.example` à jour.
**Aucun secret dans le code ni dans git.**

---

## 3. Architecture WhatsApp

- **Un numéro WhatsApp par barber** (par défaut). Chaque numéro a un `phone_number_id` Meta.
  Le webhook route chaque message entrant vers le bon barber grâce à `metadata.phone_number_id`.
- Option « numéro unique du salon » : un seul numéro pour plusieurs barbers (le bot demande alors « Avec qui ? »).
  Le modèle de données doit permettre les deux cas.
- Un numéro peut être :
  - le numéro pro existant du barber, branché en **coexistence** (le barber garde son appli WhatsApp Business et peut répondre à la main) ;
  - une **SIM dédiée** gérée uniquement par Fade.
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
- Le client peut modifier ou annuler tout seul.
- Si le barber est complet : proposer un collègue du salon (si le report est activé) avec un lien `wa.me` vers le WhatsApp du collègue et le créneau pré-rempli, ou l'inscription en liste d'attente :
  « Karim est complet samedi aprèm. Yanis a 15h30 au salon → [Prendre avec Yanis] [Préviens-moi si Karim se libère] ».
- **Salon hybride** : le bot ne gère que les plages sur RDV. Pour les autres : « Sans RDV de 10h à 19h, passe direct. »
- **Ordre de construction** : d'abord un parcours **100 % boutons** (Réserver / Modifier / Annuler → prestation → jour → créneau → récap → Oui). L'IA vient après, par-dessus. **Si l'IA ne comprend pas, on retombe sur les boutons. Le bot ne bloque jamais.**

### 4.2 Calcul des créneaux
- Dépend : des horaires du barber, de ses jours off, des créneaux bloqués, de la durée de chaque prestation, des RDV existants.
- **Aucune double réservation possible**, même si deux clients cliquent en même temps : contrainte d'exclusion Postgres (`btree_gist`, `tstzrange`) sur (barber, période) pour les RDV actifs. Ne pas compter uniquement sur une vérification applicative.

### 4.3 Rappels
- **Toujours** un rappel la veille pour : les nouveaux clients, les RDV du vendredi et du samedi, les créneaux très demandés.
- **Pas de rappel du mardi au jeudi** pour les **habitués fiables** (5 RDV honorés, aucune annulation tardive). La durée qui définit une « annulation tardive » est un paramètre (`LATE_CANCEL_HOURS`, valeur à confirmer).
- Le salon peut activer le rappel pour tout le monde.
- Rappel avec boutons **[Je viens] [J'annule]**.
  - « Je viens » → RDV confirmé dans le planning, **aucun message de réponse**.
  - « J'annule » → créneau libéré puis proposé à la liste d'attente.
  - **Pas de réponse → la place est GARDÉE.** Le RDV est marqué « non confirmé » dans le planning du barber.
- Option activable : 2e message le matin « Sans confirmation avant 10h, ta place est libérée. » Le créneau n'est libéré **qu'après** ce message et l'heure limite.

### 4.4 Liste d'attente
- Le client s'inscrit pour un barber et une plage (ex. samedi aprèm), ou « peu importe le barber ».
- Quand un créneau se libère : il est proposé **aux 3 premiers en même temps**. **Le premier qui clique le prend.** Les autres reçoivent « déjà pris, tu restes sur la liste ».
- L'inscription expire après la plage demandée.

### 4.5 Retards du barber
- Boutons **+10**, **+20**, **−10**, **« À l'heure »**. Le retard cumulé est toujours affiché.
- Seuls les clients **décalés de plus de 10 minutes** sont prévenus de leur nouvelle heure.
- **Un trou dans le planning absorbe le retard** : les clients après le trou ne sont pas décalés.
- Un client déjà prévenu d'un décalage **n'est jamais rappelé pour venir plus tôt**. Au plus : « Tu peux venir à 15h30 si t'es dispo », sans obligation.
- **Le retard d'un barber ne touche jamais les clients d'un autre barber.**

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

### 4.9 Bilan du dimanche
- Envoyé au gérant (mode salon) et à chaque barber. **Uniquement des chiffres vérifiables** :
  RDV pris par le bot, annulations reçues à l'avance, créneaux re-remplis (en €), clients envoyés vers un collègue, clients prévenus des retards.
- Jamais de chiffre estimé du type « lapins évités ».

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

---

## 6. Coûts Meta : règles de conception

- Meta facture **chaque message envoyé** par le bot, selon sa catégorie (service, utility, marketing).
- **1 000 messages de service gratuits par numéro et par mois.** Au-delà, ils sont payants. C'est pour ça qu'il y a un numéro par barber.
- Les rappels, alertes de retard et propositions de liste d'attente sont des **messages modèles « utility »** (payants, à faire approuver par Meta).
- Objectif : **coût Meta par RDV < 0,04 €.**
- Conséquences pour le code :
  - **Enregistrer chaque message envoyé** avec : numéro, client, RDV lié, catégorie, statut, date. On doit pouvoir calculer le coût par RDV et le nombre de messages par numéro et par mois.
  - Préférer les listes et boutons aux allers-retours de texte.
  - Pas d'accusé de réception inutile (ex. rien après « Je viens »).
  - **Plafond interne de messages du bot par RDV** (paramètre `MAX_BOT_MESSAGES_PER_BOOKING`). Au-delà : message court qui renvoie vers le barber, et on arrête.
  - Aucun message marketing en V1.
    - **Seule exception, voulue par le porteur du projet** : la dernière ligne de « C'est calé ✅ », « Un avis Google aide beaucoup le salon → [lien] ». Pas de message en plus (donc aucun coût Meta), la même phrase pour tous (on ne demande pas d'avis seulement aux clients contents, règle de Google), et seulement si : lien d'avis renseigné, option du salon activée (par défaut), client avec au moins 3 RDV honorés, pas de PS à ce client depuis 60 jours. Jamais sur « C'est changé ». La date du dernier PS est enregistrée (`clients.last_review_ps_at`).

---

## 7. Données personnelles (RGPD)

- Les numéros et prénoms des clients sont des données personnelles.
- Premier message à un nouveau client : une phrase courte d'information (ce qu'on garde, pourquoi, comment demander la suppression).
- Prévoir la suppression des données d'un client sur demande.
- Ne jamais logguer le contenu complet des messages en production au-delà du nécessaire. Pas de données perso dans les logs d'erreur.
- Ne jamais envoyer de données clients à un service tiers non prévu.

---

## 8. Hors V1 (ne pas coder, même si ça semble utile)

Acompte, liste noire, relance des anciens clients, réservation par DM Instagram, connexion avec Planity ou Booksy, encaissement, messages marketing (sauf le PS avis Google, voir §6).
Snapchat et Instagram : **aucune automatisation**, seulement un lien WhatsApp dans le profil du barber.

---

## 9. Feuille de route

| Étape | Contenu | Statut |
|---|---|---|
| 1 | App Meta + numéro de test. Serveur webhook qui reçoit et répond. Base de données complète. Déploiement. | **fait** (13/12/2026) |
| 2 | Calcul des créneaux + réservation 100 % boutons avec récap. Modifier, annuler. Anti double réservation. Fiche du salon, PS avis Google. | **fait** (en simulation, 12/12/2026) |
| 3 | Écran barber (page web mobile) : planning du jour, horaires, bloquer un créneau, boutons de retard. | **fait** (13/12/2026) |
| 4 | Rappel J-1, liste d'attente à 3, cascade des retards, retard client. Modèles soumis à Meta. | à faire |
| 5 | IA : texte libre et vocaux, filtre anti-perso. | à faire |
| 6 | Bilan du dimanche + suivi du coût Meta par RDV. | à faire |

**Ne travaille que sur l'étape en cours.** Mets à jour le statut de ce tableau à la fin de chaque étape.

**Étape 1 terminée le 13/12/2026** : bot déployé sur Railway, `WHATSAPP_DRY_RUN=false`, vrai message reçu et vraie réponse reçue sur un téléphone (numéro de test Meta). L'étape 2 a été faite en parallèle, en simulation ; il reste à la rejouer avec un vrai téléphone (voir « Ce qui reste », point 2).

### Étape 3 : ce qui est fait (13/12/2026, en ligne)
- Accès par **lien secret personnel** (`/b/<code>`, empreinte SHA-256 en base, session signée 30 jours). Couper un lien ferme aussitôt ses sessions. Le gérant coupe / recrée les liens de ses salariés et le sien ; ceux d'un loueur seulement par `npm run access:link`.
- **Permissions** (`src/web/permissions.ts`, testées) : le gérant ne voit d'un loueur que l'occupation du fauteuil ; un salarié gère sa journée mais pas ses horaires ni ses prix ; un loueur règle tout chez lui, fiche comprise (colonnes de `barbers`, utilisées par le bot).
- Planning du jour, **retards** (cascade, trou qui absorbe, seuil > 10 min, jamais « viens plus tôt » imposé), **imprévu** (plage fermée tout de suite, RDV annulé seulement quand le barber coche « prévenu »), bloquer (refusé s'il y a un RDV), venu / lapin (compteurs `honored_count` / `no_show_count`).
- Pas d'envoi WhatsApp depuis l'écran : bouton « Ouvrir WhatsApp » (lien `wa.me`, message pré-rempli de `fr.ts`) + case « prévenu ».
- **Notifications au barber : tranché** → écran web d'abord, WhatsApp en secours, notifications du navigateur à l'étape 4.
- Migration `0005_ecran_barber` **appliquée sur Supabase le 13/12/2026** (table `access_links` avec RLS, colonnes vérifiées). 183 tests (`npm test`).
- **En ligne et testé sur un vrai téléphone le 13/12/2026** : `SESSION_SECRET` et `PUBLIC_BASE_URL` sur Railway, lien du gérant de « Salon de test » créé (`npm run access:link -- --gerant`).

**Prochaine étape : l'étape 4.**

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
- **Étape 4 — file d'attente des tâches.** À l'étape 1, le webhook répond 200 puis traite le message en arrière-plan, dans le même processus. Si le serveur redémarre pendant ce traitement, le message est perdu (Meta ne le renverra pas, il a déjà eu son 200). À l'étape 4 (rappels, liste d'attente, cascades), mettre en place une vraie file de tâches persistée en base (ex. table de jobs + worker, ou pg-boss) : le webhook enregistre l'événement, un worker le traite et le rejoue en cas d'échec.
- **Fait à l'étape 3** : réglages des créneaux, fiche du salon et fiche du loueur modifiables sur l'écran (noms de prestation limités à 24 caractères).
- **Bloquer un créneau** (fait à l'étape 3) : refusé s'il y a un RDV, avec renvoi vers « Imprévu ». Petite fenêtre de course restante : un client qui valide son « Oui » pendant le clic « Bloquer » (les blocages ne sont pas dans la contrainte d'exclusion).
- **Étape 4 — RDV honorés automatiquement** : l'écran permet « venu / lapin » ; à l'étape 4, marquer « honoré » automatiquement après l'heure (sauf lapin signalé) pour que les compteurs servent aux rappels.
- **Numéro unique du salon (« Avec qui ? »)** : pas encore construit. Sur un numéro rattaché à un salon, le bot ne répond pas (loggué).
- **Étape 5 — texte libre hors parcours** : aujourd'hui tout texte reçu quand rien n'est en cours renvoie le 1er message (même « merci »). Le filtre anti-perso de l'étape 5 devra trier.
- **Étape 5 — questions écrites** (« c'est où ? », « vous prenez la CB ? », « vous coupez les enfants ? ») : l'IA y répondra **à partir de la fiche du salon uniquement**, en **un seul message**, court, sans bavardage. Si la réponse n'est pas dans la fiche, elle n'invente rien : dans le doute, le bot ne répond pas et laisse le barber répondre (§4.8). Pour un barber loueur : adresse et accès du salon, plus sa propre fiche.
- **Étapes 3 et 4 — notifications au barber** (« Sami a 10 min de retard », etc.). Un message WhatsApp envoyé par le bot au numéro perso du barber est facturé par Meta, et hors fenêtre de 24 h il exige un modèle approuvé. **Tranché à l'étape 3** : écran web d'abord, WhatsApp en secours, notifications du navigateur à l'étape 4.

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

1. **Numéro WhatsApp de chaque barber** : numéro pro en coexistence ou SIM dédiée, branché sur son barber (`npm run db:seed` en attendant l'écran barber).
2. **Plages horaires par jour, pauses incluses** : une plage par morceau de journée (ex. mardi 10h-13h et 14h-19h). **Vendredi : prévoir la pause de la prière** (ex. 10h-12h30 et 14h-19h). Aucun créneau n'est proposé pendant une pause, et une prestation qui déborderait dessus n'est pas proposée (testé). Noter aussi les jours off et les congés déjà prévus.
3. **Prestations** : nom court (24 caractères visibles dans les listes WhatsApp), durée, prix.
4. **Fiche du salon** (ligne « ℹ️ Infos du salon » du 1er menu) : adresse et accès (métro, étage, code), moyens de paiement, tarifs affichés, âge minimum pour un enfant, règle en cas de retard. Tout est optionnel ; seuls les champs remplis s'affichent. En mode loueur, tarifs, paiement, âge et retard sont ceux du loueur, pas ceux du salon.
5. **Lien d'avis Google** du salon (lien « demander des avis » de sa fiche Google). Il sert au PS de « C'est calé » (voir §6) ; le PS peut être désactivé pour le salon.
6. **Raccourci « rdv »** que le barber tape pour envoyer son lien WhatsApp (`https://wa.me/<numéro>`) avec une phrase courte :
   - dans les **réponses enregistrées d'Instagram** ;
   - dans les **réponses rapides de WhatsApp Business** (numéro perso ou ancien numéro pro du barber).
   C'est le barber qui envoie, à la main : aucune automatisation sur Instagram (§8).
7. **Lien WhatsApp dans les profils Snap et Insta** du salon et de chaque barber.
