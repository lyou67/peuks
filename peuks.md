# Peuks : où on en est

## Les accès de l'app : en ligne depuis le 23 décembre 2026

- Une personne, un lien, une app. L'en-tête dit le rôle : « Salon X · gérant », « Karim · barber ».
- **Gérant** : Mon planning · Équipe · Salon · Bilan · Réglages. « Je coupe aussi » se coupe seulement s'il n'a plus de RDV à venir.
- **Salarié ou apprenti** : Mon planning · Réglages. **Loueur** : Mon planning · Bilan · Réglages.
- D'un loueur, le gérant voit le prénom et l'occupation, rien d'autre.
- Nouveau : « Il ne travaille plus ici » (salariés, apprentis), chacun renouvelle son propre lien.
- App installable sur l'iPhone ; si elle n'est pas connectée, on colle son lien. Pas encore essayé sur un vrai iPhone.
- Tarifs : le gérant paie pour lui et ses salariés, chaque loueur pour lui.

**Ce qui reste, dans cet ordre**
La migration 0011 est appliquée sur Supabase (23/12/2026).
1. Salon de test : `npm run salon:test-acces` (montre), puis `-- --appliquer`. **Avant ça, ne pas toucher « Je coupe aussi » dans l'app** : cela créerait un 2e Yanis.
2. Essai sur iPhone.

## Étape 5bis, report vers un collègue : en ligne depuis le 23 décembre 2026

- Barber complet : la liste des jours montre « Karim complet · Yanis dispo », avec les heures et le prix de Yanis (2 collègues au plus).
- Numéro différent : lien WhatsApp avec un code valable 30 min ; Yanis ne voit rien tant que le client ne lui écrit pas.
- Coupé par défaut : le gérant l'active pour ses salariés ; un loueur choisit « envoyer » et « recevoir ».
- Numéro unique du salon : « Avec Karim comme d'habitude ? », ou la liste des barbers + « Peu importe ».
- Le bot rend le bonjour : « Wesh », « Salam », « Bonsoir »… sinon « Salut ».
- Le RDV porte « reporté depuis Karim » et compte dans son bilan.

**Testé sur un vrai téléphone le 23/12/2026** : Karim complet, RDV pris chez le collègue de démo puis annulé. Démo retirée.

**Ce qui reste** : tester le lien avec code et « Avec qui ? », qui demandent un 2e vrai numéro.

## Site vitrine : codé le 19 décembre 2026, pas encore en ligne

- Dépôt à part `peuks-site` (HTML/CSS/JS sans framework), hébergement prévu sur Cloudflare Pages ; ne touche pas au bot ni à Railway.
- Une page (hero photo, fonctionnement, fonctions, prix « à partir de 29 € HT / mois », FAQ) + confidentialité, suppression des données, mentions légales (FR + EN, pour la validation Meta).
- Lighthouse mobile en local : performance 93, accessibilité 100, bonnes pratiques 100, SEO 100.
- Reste : remplir les placeholders (`npm run placeholders`), acheter peuks.fr (libre au 19/12), créer le dépôt GitHub et le projet Cloudflare Pages.
- À coder côté bot avant la validation Meta : le mot « SUPPRIMER » (annoncé sur la page de suppression, pas encore géré).

## Étape 5, bilan du dimanche : en ligne depuis le 16 décembre 2026

- Chaque dimanche à 20h (réglable par salon), sur le WhatsApp perso, pour la semaine de dimanche 20h à dimanche 20h.
- Chiffres : RDV pris, annulations à l'avance, places re-remplies (nombre et €), envoyés chez un collègue, prévenus d'un retard, lapins.
- Le barber reçoit ses chiffres. Le gérant reçoit le total de ses salariés.
- Gérant qui coupe aussi : un seul message, avec sa ligne « Toi : X RDV, Y lapins ».
- D'un loueur, le gérant ne reçoit que l'occupation du fauteuil, dans un message à part.
- Semaine sans activité : aucun message.
- Le gérant met son numéro et l'heure d'envoi sur son écran, onglet « Bilan ». Ce numéro n'est jamais traité comme un client.
- Coût Meta par salon et par semaine : `npm run couts`. Essai sans attendre dimanche : `npm run simulate -- bilan`.

**Ce qui reste**
1. Attendre que Meta valide les 3 modèles : `npm run meta:templates -- statut`.
2. Saisir les numéros perso : gérant (onglet « Bilan »), barbers (Réglages, onglet « Retards »).
3. Vérifier le premier bilan réel, dimanche 20 décembre à 20h.

**Prochaine étape, à faire avant le pilote** : le report vers un collègue du §4.1 (« Karim est complet samedi, Yanis a 15h30 »).

## Étape 4C, en ligne depuis le 16 décembre 2026

Fusionné dans `main` et déployé sur Railway. La migration 0008 est appliquée sur Supabase. 436 tests automatiques passent.

### Ce que ça fait

**Le barber a du retard**
- Il appuie sur +10, +20, −10 ou « À l'heure ». Peuks attend 2 minutes (au cas où il appuie encore), puis écrit aux clients décalés de plus de 10 min.
- Un trou dans le planning absorbe le retard. Le retard de Karim ne touche jamais les clients de Yanis.
- Un client déjà prévenu n'est jamais rappelé pour venir plus tôt. Au plus : « tu peux venir à 15h30 si t'es dispo ».
- Chaque client a une page « est-ce que mon barber a du retard ? », avec le lien dans « C'est calé ». Aucune donnée personnelle dessus.

**« T'es à l'heure ? »**
- Question sur le WhatsApp perso du barber, avec [Oui] [+10] [+20].
- Vendredi et samedi par défaut, au plus toutes les 2 h, seulement s'il a un RDV dans l'heure.
- Il saisit son numéro, choisit ses jours ou coupe la question dans Réglages, onglet « Retards ».

**Le client a du retard**
- Il appuie sur « Je suis en retard » ou écrit le mot « retard », puis choisit 5, 10 ou 15 min +.
- Le barber répond sur WhatsApp ou sur son écran : Je le prends / Il passe après le suivant / Il reprend RDV.
- Pas de réponse en 5 min : la place est gardée.
- « Il reprend RDV » ne compte pas comme une annulation du client. C'est noté dans un compteur à part.

**Le barber a un imprévu**
- Il choisit une plage ou la journée, voit les RDV qui vont sauter, confirme.
- Chaque client reçoit : prendre avec un collègue (si le report est activé), un autre jour, ou annuler.
- Chez un loueur, seul le loueur peut le faire. Le gérant ne le peut jamais.

### Pour le tester sans téléphone

Serveur lancé (`npm run dev`, `WHATSAPP_DRY_RUN=true`) :

```
npm run simulate -- retard +20
npm run simulate -- alertes
npm run simulate -- page
npm run simulate -- verif
npm run simulate -- barber "+10"
npm run simulate -- retard-client
npm run simulate -- choix "10 min"
npm run simulate -- barber "Je le prends"
npm run simulate -- delai
npm run simulate -- imprevu 14:00 19:00
```

### Ce qui reste pour finir 4C

Tester sur un vrai téléphone, en particulier les boutons des messages modèles.

### Reporté

- Notifications du navigateur pour le barber.
