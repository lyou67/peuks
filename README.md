# Fade (Memolyou)

Bot WhatsApp de prise de RDV pour barbershops. Le cahier des charges est dans [CLAUDE.md](CLAUDE.md).

## Démarrer en local

Il faut Node.js 24 ou plus récent.

```powershell
npm install
Copy-Item .env.example .env   # puis remplis les valeurs dans .env
npm run db:migrate            # crée / met à jour les tables dans Supabase
npm run dev                   # serveur sur http://localhost:3000
```

Pour que Meta puisse joindre ton PC, ouvre un tunnel dans un autre terminal :

```powershell
cloudflared tunnel --url http://localhost:3000
```

L'URL du webhook est alors `https://<adresse-du-tunnel>/webhook`. Attention : cette adresse change à chaque lancement du tunnel.

## Scripts

| Commande | Rôle |
|---|---|
| `npm run dev` | Serveur en développement (redémarre à chaque modification) |
| `npm run build` | Compile le TypeScript dans `dist/` |
| `npm start` | Lance la version compilée (Railway) |
| `npm test` | Tests automatiques (Vitest + Postgres en mémoire, sans Internet ni Supabase) |
| `npm run typecheck` | Vérifie les types |
| `npm run db:generate` | Génère une nouvelle migration après une modification de `src/db/schema.ts` |
| `npm run db:migrate` | Applique les migrations sur la base |
| `npm run db:seed -- --phone-number-id … --display "…" --barber Karim --salon "…"` | Branche un numéro WhatsApp sur un barber |

## Les deux URL Supabase

| Variable | Connexion Supabase | Port | Utilisée par |
|---|---|---|---|
| `DATABASE_URL` | Pooler, mode **transaction** | 6543 | L'application (local et Railway). Le client est réglé avec `prepare: false`, car ce mode ne gère pas les requêtes préparées. |
| `DATABASE_URL_MIGRATIONS` | Pooler, mode **session** | 5432 | `db:migrate` et `db:seed` uniquement. |

La connexion « directe » de Supabase passe uniquement en IPv6, et beaucoup de box et de serveurs ne l'atteignent pas. C'est pour ça qu'on passe par le pooler.

## Organisation du code

```
src/
  server.ts            point d'entrée (lit la config, démarre Fastify)
  app.ts               routes : /health, GET /webhook, POST /webhook
  config.ts            variables d'environnement
  bot/handle-event.ts  ce que le bot fait de chaque message / statut reçu
  whatsapp/            signature, lecture des webhooks, envoi (texte, boutons, liste), limites Meta
  messages/fr.ts       TOUS les textes envoyés aux clients
  db/                  schéma Drizzle, connexion, migrations, seed
drizzle/               migrations SQL versionnées (0001 = anti double réservation + RLS)
test/                  tests Vitest
```

## Sécurité

- Aucun secret dans git : tout passe par `.env` en local et par les variables Railway en production.
- Chaque webhook est vérifié avec `X-Hub-Signature-256` sur le corps brut de la requête.
- Le RLS est activé sur toutes les tables. L'API REST publique de Supabase ne peut donc rien lire.
- Les logs ne contiennent ni numéro de téléphone, ni contenu de message, ni token.
