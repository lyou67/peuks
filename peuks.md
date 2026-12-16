# Peuks : où on en est

## Étape 4C, codée le 16 décembre 2026

Tout est sur la branche `etape-4c`, en local. Rien n'est en ligne : pas de push, rien sur Railway, migration pas appliquée. 436 tests automatiques passent.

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

Serveur lancé (`npm run dev`, `WHATSAPP_DRY_RUN=true`), une fois la migration 0008 appliquée sur la base utilisée :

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

1. Relire et valider la migration `drizzle/0008_retards_et_imprevu.sql`, puis l'appliquer sur Supabase.
2. Seulement après : push et déploiement Railway. Dans cet ordre, sinon le nouveau code cherche des colonnes qui n'existent pas.
3. Tester sur un vrai téléphone, en particulier les boutons des messages modèles.

### Reporté

- Notifications du navigateur pour le barber.
