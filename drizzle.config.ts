import { defineConfig } from 'drizzle-kit';

// Utilisé seulement par `npm run db:generate` (génération des fichiers SQL de migration).
// L'application des migrations se fait avec `npm run db:migrate` (src/db/migrate.ts).
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
});
