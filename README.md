# Fade (Memolyou)

Bot WhatsApp de prise de RDV pour barbershops. Le cahier des charges est dans [CLAUDE.md](CLAUDE.md).

## Démarrer en local

Il faut Node.js 26 (la même version que sur Railway, fixée dans `package.json`).

```powershell
npm install
Copy-Item .env.example .env   # puis remplis les valeurs dans .env
npm run db:migrate            # crée / met à jour les tables dans Supabase
npm run dev                   # serveur sur http://localhost:3000
```

Sous Windows PowerShell 5.1, tape `chcp 65001` avant `npm run dev`, sinon les accents et les emojis s'affichent mal dans le terminal.

Pour que Meta puisse joindre ton PC, ouvre un tunnel dans un autre terminal :

```powershell
cloudflared tunnel --url http://localhost:3000
```

L'URL du webhook est alors `https://<adresse-du-tunnel>/webhook`. Attention : cette adresse change à chaque lancement du tunnel.

## Mode simulation (sans Meta)

Avec `WHATSAPP_DRY_RUN=true` dans `.env`, aucun message ne part chez Meta. Le bot affiche ses réponses dans le terminal du serveur (destinataire masqué, texte, options **numérotées**) et les enregistre en base avec le statut `simule`.

Pour jouer un client sans téléphone, lance ces commandes pendant que le serveur tourne :

```powershell
npm run simulate -- texte "Salut, t'as de la place samedi ?"
npm run simulate -- choix 2          # clique sur la 2e option du dernier message reçu
npm run simulate -- choix "Coupe"    # ou sur l'option qui porte ce titre
npm run simulate -- texte "Salut" --from 33700000002 --nom Yanis   # un 2e client
npm run simulate -- texte "Salut" --doublon   # le même webhook envoyé 2 fois : le bot ne doit répondre qu'une fois
```

Le script signe le faux webhook avec `META_APP_SECRET`, exactement comme le fait Meta. Pour `choix`, il relit le fichier `.simulation/` que le serveur écrit en mode simulation (options du dernier message de chaque faux client, numéro non écrit en clair, ignoré par git).

Chaque message simulé reçoit un faux identifiant `wamid.SIMU…`. On peut alors simuler le **statut** que Meta envoie après chaque message, avec son objet `pricing` (la facturation), puis lire le coût :

```powershell
npm run simulate -- statut dernier --pricing utility    # le dernier message : modèle utility, facturé
npm run simulate -- statut dernier --pricing gratuit    # message libre dans les 1 000 gratuits du mois
npm run simulate -- statut dernier --pricing service --statut read   # message libre au-delà des 1 000
npm run couts
```

En simulation, la phrase RGPD revient dans chaque 1er message : elle n'est jamais notée « reçue », puisque rien ne part chez Meta. C'est voulu.

## Tester le parcours de réservation (étape 2)

**Préparation (une seule fois, modifie la base Supabase)** :

```powershell
npm run db:migrate
```

```powershell
npm run db:seed-agenda -- --adresse "12 rue Oberkampf, 75011 Paris"
```

Le seed donne à Karim 3 prestations (Coupe 30 min 20 €, Coupe + barbe 45 min 25 €, Barbe 20 min 12 €), des horaires du mardi au samedi (10h-13h et 14h-19h), un jour off le jeudi qui vient et un créneau bloqué le mercredi qui vient de 15h à 16h. Il affiche les dates exactes. Il remplit aussi une fiche de salon de démo (accès, paiement, tarifs, règle de retard) ; `--sans-fiche` pour ne pas y toucher, `--avis "https://…"` pour le lien d'avis Google.

Ensuite, `WHATSAPP_DRY_RUN=true` dans `.env`, `chcp 65001` puis `npm run dev`, et dans un 2e terminal :

| # | Commande | Ce que tu dois voir dans le terminal du serveur |
|---|---|---|
| 1 | `npm run simulate -- texte "Salut"` | Liste avec les 3 prestations (durée, prix), « ℹ️ Infos du salon » + phrase RGPD |
| 1 bis | `npm run simulate -- choix "ℹ️ Infos du salon"` | UN message : la fiche du salon (seulement les champs remplis), puis les 3 prestations |
| 2 | `npm run simulate -- choix Coupe` | 7 jours avec de la place, sans le jeudi off ni dimanche/lundi, + « Autre prestation » |
| 3 | `npm run simulate -- choix 1` | 8 heures au plus + « Toutes les heures » + « Autre jour » |
| 4 | `npm run simulate -- choix "Toutes les heures"`, `choix "Plus tard ▸"`, `choix "◂ Plus tôt"`, puis `choix "Autre jour"` | Toutes les heures de 15 en 15, la suite (avec « ◂ Plus tôt » en tête), le retour, puis de nouveau les jours |
| 5 | Choisis le mercredi (son numéro) | 14h30 et 16h (ils touchent le créneau bloqué), ni 15h ni 15h30 |
| 6 | `npm run simulate -- choix 1` | Récap « Mercredi … à 16h, coupe, c'est bon ? [Oui] [Changer] ». Toujours aucun RDV dans la table `appointments` |
| 7 | `npm run simulate -- texte "plutôt 15h ?"` puis `texte "?"` | Le récap revient avec « je marche seulement avec les boutons », puis plus rien |
| 8 | `npm run simulate -- choix Oui` | « C'est calé avec Karim ✅ » : jour, date, heure, prestation, prix, adresse. Le RDV est dans `appointments` |
| 9 | `npm run simulate -- texte "Salut"` | « Tu as déjà un RDV … » + lignes « Modifier mon RDV » / « Annuler mon RDV » |
| 10 | `choix "Modifier mon RDV"`, un jour, une heure, `choix Oui` | « Ton RDV actuel : … », récap « … au lieu de … », puis « C'est changé ✅ Ton nouveau RDV avec Karim : ». Toujours 1 seul RDV en base |
| 11 | `texte "Salut"`, `choix "Annuler mon RDV"`, `choix "Non, je garde"` | Question d'annulation, puis **aucun** message. RDV intact |
| 12 | `texte "Salut"`, `choix "Annuler mon RDV"`, `choix "Oui, j'annule"` | « C'est annulé ✅ … est bien supprimé. ». Statut `annule` en base |
| 13 | Client 1 jusqu'au récap d'un créneau, client 2 (`--from 33700000002 --nom Yanis`) jusqu'au récap du même créneau. Client 2 `choix Oui`, puis client 1 `choix Oui` | Client 1 reçoit « Aïe, ce créneau vient d'être pris 😕 » avec les créneaux restants |
| 14 | Au milieu d'un parcours : Ctrl+C sur le serveur, `npm run dev`, puis `choix 1` | Le parcours continue là où il était |

Les cas difficiles à jouer à la main (deux « Oui » à la même milliseconde, double clic, plafond de messages, changement d'heure, PS avis Google) sont couverts par `npm test`.

Le PS « Un avis Google aide beaucoup le salon → lien » n'apparaît pas encore pour un vrai client : il faut au moins 3 RDV honorés, et rien ne marque encore un RDV comme honoré (écran barber, étape 3).

## Écran barber (étape 3)

Page web pour mobile, ouverte par un **lien secret personnel** (`https://…/b/<code>`) qui pose une session de 30 jours. Variables : `SESSION_SECRET` (sans elle, l'écran est désactivé, le bot marche) et `PUBLIC_BASE_URL`.

**Une personne, un lien.** Onglets selon le rôle (détail : CLAUDE.md §5.1) : gérant (Mon planning s'il coupe · Équipe · Salon · Bilan · Réglages), salarié ou apprenti (Mon planning · Réglages), loueur (Mon planning · Bilan · Réglages). Installable sur l'iPhone depuis Safari (Partager → « Sur l'écran d'accueil ») ; si l'app n'est pas connectée, on y colle son lien.

- **Barber** : planning du jour (◂ ▸), retard (+10, +20, −10, À l'heure), clients à prévenir avec un bouton « Ouvrir WhatsApp » (message pré-rempli) et « ✓ Prévenu », bloquer un créneau ou un jour off, « Imprévu », venu / lapin.
- **Gérant** : « Je coupe aussi », équipe (liens, départ d'un salarié ou apprenti), fiche du salon, bilan. D'un **loueur**, il ne voit que le prénom et l'occupation du fauteuil : ni agenda, ni horaires, ni prix, ni lien.
- **Salarié** : ses horaires, prestations et prix sont réglés par le gérant. **Loueur** : il règle tout lui-même, y compris sa fiche (paiement, tarifs, retard).
- Rien ne part encore sur WhatsApp depuis l'écran : c'est le barber qui envoie (étape 4 = envois automatiques).

Premier lien : `npm run access:link -- --gerant --salon "Salon Test"` (affiché une seule fois). Ensuite, le gérant crée ceux de ses salariés depuis son écran. Celui d'un loueur : `npm run barber:lien`.

Si le gérant coupe, relier sa fiche : `npm run salon:gerant -- --salon "Salon Test" --barber Karim` (il garde un seul lien, celui du gérant).

## Installer un salon

Copier `salons/exemple.json` en `salons/<nom>.json` (ces fichiers ne vont pas dans git : ils contiennent des numéros), le remplir, puis :

```
npm run salon:installer -- salons/<nom>.json              # à blanc : montre ce qui changerait
npm run salon:installer -- salons/<nom>.json --appliquer  # écrit dans la base du .env, affiche les liens
# "paiement" est une liste : ["CB"], ["Espèces"] ou ["CB", "Espèces"].
# Par barber, "supplements": [{ "nom": "Contours", "duree": 10, "prix": "5" }] est facultatif.
```

Relançable sans doublon : seul ce qui manque est ajouté, les différences avec la base sont listées. Pour écraser : `--remplacer horaires` et / ou `--remplacer prix` (liste, puis « oui » à taper). Les liens ne s'affichent qu'une fois ; `PUBLIC_BASE_URL` (ou `--url`) doit être l'adresse en ligne.

## Surveillance

`/surveillance` répond « ok » (200) ou « erreur » (503). Le détail : `npm run alertes` (lecture seule) ou les logs.

Dans UptimeRobot (service extérieur : il prévient même si le serveur Peuks est arrêté) : nouveau moniteur HTTP(s) sur `https://<domaine>/surveillance`, toutes les 5 min, alerte par e-mail. **Tester l'e-mail** une fois : mettre pendant quelques minutes une adresse qui n'existe pas (`/surveillance-test`), attendre l'e-mail, remettre la bonne.

## Report vers un collègue (étape 5bis)

Coupé par défaut. Salon : le gérant l'active (écran, onglet « Équipe »). Loueur : ses deux cases « envoyer » et « recevoir » (réglages, onglet « RDV »).

**Attention : ces commandes écrivent dans la base de `.env`** (un barber de démo « Rayan », des faux RDV). Serveur lancé avec `npm run dev`.

Même conversation (Rayan n'a pas de numéro à lui) :

```
npm run simulate -- collegue
npm run simulate -- complet
npm run simulate -- texte "Salut"
npm run simulate -- choix "Coupe"
npm run simulate -- choix 1          # le jour « … complet · Rayan dispo »
npm run simulate -- choix 1          # une heure chez Rayan
npm run simulate -- choix "Oui"
```

Deux numéros (lien `wa.me` avec un code) : `collegue numero` à la place de `collegue`, et après le choix de l'heure :

```
npm run simulate -- lien             # envoie le code sur le numéro de Rayan
npm run simulate -- choix "Oui"
```

Pour tout enlever : `npm run simulate -- collegue retirer`.

## Formulaire de réservation

Un salon est en mode **boutons** (par défaut) ou **formulaire**. Sans `--appliquer`, chaque commande montre seulement ce qu'elle ferait. Elles écrivent dans la base du `.env`.

1. Une seule fois : `FLOW_PRIVATE_KEY` du `.env` recopiée sur Railway, code en ligne, migration appliquée.
2. Pour chaque numéro (même sur un nouveau compte WhatsApp) : `npm run formulaire -- publier --numero 33612345678 --appliquer`. Contrôle le serveur, envoie la clé publique, crée et publie le formulaire. Peut être relancé sans risque. Autre compte : `--waba <id>`.
3. `npm run formulaire -- activer --salon "Chez Yanis" --appliquer`. Retour en arrière immédiat : `boutons` à la place d'`activer`.
4. Facultatif : `npm run formulaire -- logo --salon "Chez Yanis" --fichier logo.png --appliquer` (PNG ou JPEG, 290 ko au plus).

`npm run formulaire -- statut` : le mode de chaque numéro. Un formulaire publié ne se modifie plus : si les écrans changent, relancer « publier » pour chaque numéro.

## Essai du formulaire WhatsApp

Le formulaire de réservation sur le numéro de **test** Meta. Salon, prix et horaires inventés, aucun vrai RDV, rien en base ni sur Railway.

1. Chaque téléphone est déclaré comme destinataire du numéro de test (Meta, « Configuration de l'API ») et lui écrit « Salut ».
2. `npm run formulaire:essai -- 33612345678 33698765432` : ouvre un tunnel, prépare le brouillon chez Meta, l'envoie, affiche le temps de chaque réponse. Un lien d'aperçu web est toujours affiché ; si Meta refuse l'envoi, il y en a un par téléphone.
3. À essayer : changer de barber, le jour « complet » (liste d'attente), « Plus de jours », « Toutes les heures », et 17h chez Karim (la première fois, « vient d'être pris »).
4. Ctrl+C : bilan des temps. Le formulaire ne marche plus une fois la commande arrêtée.

## Scripts

| Commande | Rôle |
|---|---|
| `npm run dev` | Serveur en développement (redémarre à chaque modification) |
| `npm run build` | Compile le TypeScript dans `dist/` |
| `npm start` | Lance la version compilée (Railway) |
| `npm test` | Tests automatiques (Vitest + Postgres en mémoire, sans Internet ni Supabase) |
| `npm run essai` | Écran barber sur un téléphone du même Wi-Fi : base en mémoire, salon inventé, rien vers Supabase ni Meta |
| `npm run typecheck` | Vérifie les types |
| `npm run db:generate` | Génère une nouvelle migration après une modification de `src/db/schema.ts` |
| `npm run db:migrate` | Applique les migrations sur la base |
| `npm run db:seed -- --phone-number-id … --display "…" --barber Karim --salon "…"` | Branche un numéro WhatsApp sur un barber |
| `npm run db:seed-agenda -- [--barber Karim] [--adresse "…"] [--avis "https://…"] [--sans-fiche]` | Installe l'agenda de démo (prestations, horaires, jour off, créneau bloqué) et la fiche du salon de démo |
| `npm run simulate -- texte "…"` / `choix 2` / `statut dernier --pricing utility` | Envoie un faux webhook signé au serveur local (message, clic, ou statut avec facturation) |
| `npm run meta:templates -- verifier` / `soumettre` / `statut` | Modèles WhatsApp : contrôle local, soumission à Meta, statut (signale un modèle reclassé en marketing) |
| `npm run couts -- --mois 2026-12 [--detail]` | Coût Meta du mois : par numéro, par RDV, payants contre gratuits, compteur sur 1 000, formulaires envoyés / terminés / abandonnés / repassés aux boutons (lecture seule) |
| `npm run db:check-skip-locked` | Vérifie sur Supabase que deux workers ne prennent jamais la même tâche (crée puis supprime ses propres tâches de test) |
| `npm run meta:check -- --phone-number-id …` | Vérifie le token Meta du `.env` (lecture seule : aucun message envoyé, aucun accès à la base) |
| `npm run access:link -- --barber Karim` / `--gerant --salon "…"` / `--liste` / `--couper` | Liens d'accès à l'écran barber |
| `npm run salon:gerant -- --barber Karim` | Relie le gérant à la fiche d'un barber (même salon, jamais un loueur) |
| `npm run barber:lien -- --barber Younes` | Crée ou renouvelle le lien d'un barber (seul moyen pour un loueur) ; affiché seulement dans le terminal |
| `npm run barber:statut -- --barber Younes --statut loueur` | Change le statut (`salarie`, `apprenti`, `loueur`) |
| `npm run barber:depart -- --barber Younes [--retour]` | Il ne travaille plus ici (ou il revient) |
| `npm run salon:installer -- salons/<nom>.json [--appliquer]` | Installe un salon à partir d'un fichier |
| `npm run client:supprimer -- --telephone "06 …" [--appliquer]` | Même effet que « SUPPRIMER » écrit au bot : RDV à venir annulés, données effacées (à blanc par défaut) |
| `npm run incompris` | Messages non compris par semaine, part des conversations, abandon, 50 derniers (lecture seule) |
| `npm run formulaire -- statut \| publier \| activer \| boutons \| logo` | Formulaire de réservation d'un numéro ou d'un salon (voir plus haut) |
| `npm run alertes` | Détail de ce que `/surveillance` signale |
| `npm run salon:test-acces [-- --appliquer]` | « Salon de test » : Yanis gérant, Karim salarié ; sans `--appliquer`, montre seulement |

## Les deux URL Supabase

| Variable | Connexion Supabase | Port | Utilisée par |
|---|---|---|---|
| `DATABASE_URL` | Pooler, mode **transaction** | 6543 | L'application (local et Railway). Le client est réglé avec `prepare: false`, car ce mode ne gère pas les requêtes préparées. |
| `DATABASE_URL_MIGRATIONS` | Pooler, mode **session** | 5432 | `db:migrate`, `db:seed` et `db:seed-agenda` uniquement. |

La connexion « directe » de Supabase passe uniquement en IPv6, et beaucoup de box et de serveurs ne l'atteignent pas. C'est pour ça qu'on passe par le pooler.

## Déploiement sur Railway

Le serveur tourne sur Railway, branché sur le dépôt GitHub privé `peuks` : **chaque `git push` sur `main` redéploie tout seul**. Railway installe les dépendances, lance `npm run build`, puis démarre le serveur. La version de Node est celle de `engines.node` dans `package.json`.

Réglages du service, faits dans le tableau de bord Railway (pas de fichier de config dans le repo : ce format est abandonné par Railway au 1er janvier 2027) :

| Réglage | Valeur | Pourquoi |
|---|---|---|
| Région | EU West (Amsterdam) | La plus proche de Supabase (Paris) |
| Custom Start Command | `node dist/server.js` | Sans `npm` au milieu, le signal d'arrêt arrive directement au serveur, qui finit ses traitements avant de couper |
| Healthcheck Path | `/health` | Railway ne bascule sur la nouvelle version que si elle répond |
| Serverless (Settings > Deploy) | **désactivé** | Le worker de la file de tâches (rappels, liste d'attente…) tourne dans ce service : il ne doit jamais se mettre en veille |
| Public Networking | domaine `….up.railway.app` | URL du webhook à mettre chez Meta : `https://<domaine>/webhook` |

Variables (onglet **Variables**) :

- les mêmes que dans `.env`, **sauf** `PORT` (Railway le fournit) et `DATABASE_URL_MIGRATIONS` (les migrations se lancent depuis le PC) ;
- `NODE_ENV=production` ;
- `WHATSAPP_DRY_RUN=true` tant qu'on reste en simulation ;
- `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=15` : temps laissé à l'ancienne version pour finir ses traitements lors d'un redéploiement.

Les **migrations ne sont jamais lancées par Railway**. Quand une modification en demande une : `npm run db:migrate` depuis le PC, **avant** de pousser le code qui en a besoin.

Logs : service > **Deployments** > **View logs**. En simulation, les réponses du bot s'y affichent (destinataire masqué).

## Organisation du code

```
src/
  server.ts            point d'entrée (lit la config, démarre Fastify)
  app.ts               routes : /health, GET /webhook, POST /webhook (+ écran barber)
  web/                 écran barber : liens d'accès et sessions, permissions salon / loueur, routes, pages HTML
  config.ts            variables d'environnement
  clock.ts             horloge injectée (aucun Date.now() caché)
  jobs/                file de tâches en base : planification, worker (SKIP LOCKED, nouvelles tentatives), webhooks
  costs/               coût Meta (pricing des statuts × tarifs de la config) par RDV, numéro et mois
  bot/handle-event.ts  idempotence, statuts, client ; passe les messages au parcours
  bot/flow.ts          le parcours : réserver, modifier, annuler (étapes, récap, « Oui »)
  bot/screens.ts       construit chaque message (liste, boutons, texte)
  bot/greeting.ts      salutation miroir
  referral/            report vers un collègue : qui peut, lesquels, codes « RDV-7F3K »
  bot/conversation.ts  mémoire du parcours en base (table conversations)
  agenda/              heure de Paris, créneaux libres, RDV, retards (cascade), blocages / imprévu, réglages
  whatsapp/            signature, lecture des webhooks, envoi intelligent (fenêtre 24 h, plafonds), modèles, limites Meta, simulation
  messages/fr.ts       TOUS les textes envoyés aux clients
  db/                  schéma Drizzle, connexion, migrations, seeds
drizzle/               migrations SQL versionnées (0001 = anti double réservation + RLS, 0003 = conversations, 0004 = fiche du salon, 0005 = écran barber, 0006 = file de tâches et coût, 0016 = paiement CB / Espèces)
test/                  tests Vitest
```

## Sécurité

- Aucun secret dans git : tout passe par `.env` en local et par les variables Railway en production.
- Chaque webhook est vérifié avec `X-Hub-Signature-256` sur le corps brut de la requête.
- Le RLS est activé sur toutes les tables. L'API REST publique de Supabase ne peut donc rien lire.
- Les logs ne contiennent ni numéro de téléphone, ni contenu de message, ni token.
