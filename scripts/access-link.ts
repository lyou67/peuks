/**
 * Liens d'accès à l'écran barber, en ligne de commande (pour Memolyou).
 * Seul Peuks peut donner son lien à un barber LOUEUR (§5) : ici, ou avec `npm run barber:lien`.
 *
 * Usage :
 *   npm run access:link -- --liste [--salon "Salon Test"]
 *   npm run access:link -- --barber Karim [--salon "Salon Test"]           nouveau lien (coupe l'ancien)
 *   npm run access:link -- --gerant --salon "Salon Test"                   nouveau lien du gérant
 *   npm run access:link -- --barber Karim --couper                         coupe sans en recréer
 *
 * Le lien n'est affiché qu'une fois : envoie-le tout de suite à la personne.
 * Utilise PUBLIC_BASE_URL (ou --url) pour fabriquer l'adresse.
 */
import { and, asc, eq, ilike, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { parseArgs } from 'node:util';
import { loadDotEnv } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { createAccessLink, linkUrl, revokeLinks } from '../src/web/access.js';

loadDotEnv();

const { values } = parseArgs({
  options: {
    liste: { type: 'boolean', default: false },
    barber: { type: 'string' },
    gerant: { type: 'boolean', default: false },
    salon: { type: 'string' },
    couper: { type: 'boolean', default: false },
    url: { type: 'string' },
  },
});

const dbUrl = process.env.DATABASE_URL_MIGRATIONS?.trim() || process.env.DATABASE_URL?.trim();
if (!dbUrl) {
  console.error('DATABASE_URL_MIGRATIONS manquante (voir .env.example).');
  process.exit(1);
}
const client = postgres(dbUrl, { max: 1, prepare: false });
const db = drizzle({ client, schema }) as unknown as Db;

async function findSalon(name: string | undefined) {
  const rows = await db
    .select({ id: schema.salons.id, name: schema.salons.name })
    .from(schema.salons)
    .where(name ? ilike(schema.salons.name, name) : undefined);
  if (rows.length !== 1) throw new Error(name ? `Salon « ${name} » : ${rows.length} trouvé(s)` : 'Plusieurs salons : précise --salon');
  return rows[0]!;
}

try {
  const base = values.url?.trim() || process.env.PUBLIC_BASE_URL?.trim();

  if (values.liste) {
    const rows = await db
      .select({
        salon: schema.salons.name,
        barber: schema.barbers.firstName,
        role: schema.accessLinks.role,
        createdAt: schema.accessLinks.createdAt,
        lastUsedAt: schema.accessLinks.lastUsedAt,
      })
      .from(schema.accessLinks)
      .innerJoin(schema.salons, eq(schema.salons.id, schema.accessLinks.salonId))
      .leftJoin(schema.barbers, eq(schema.barbers.id, schema.accessLinks.barberId))
      .where(and(isNull(schema.accessLinks.revokedAt), values.salon ? ilike(schema.salons.name, values.salon) : undefined))
      .orderBy(asc(schema.salons.name));
    if (rows.length === 0) console.log('Aucun lien actif.');
    for (const r of rows) {
      console.log(`${r.salon} · ${r.role === 'gerant' ? 'gérant' : r.barber} · créé le ${r.createdAt.toISOString().slice(0, 10)} · ${r.lastUsedAt ? `ouvert le ${r.lastUsedAt.toISOString().slice(0, 10)}` : 'jamais ouvert'}`);
    }
  } else if (values.gerant) {
    const salon = await findSalon(values.salon);
    if (values.couper) {
      console.log(`${await revokeLinks(db, { role: 'gerant', salonId: salon.id })} lien(s) du gérant coupé(s).`);
    } else {
      if (!base) throw new Error('PUBLIC_BASE_URL manquante (ou --url)');
      const { token } = await createAccessLink(db, { role: 'gerant', salonId: salon.id, revokeOthers: true });
      console.log(`Nouveau lien du gérant de « ${salon.name} » (l'ancien est coupé) :\n${linkUrl(base, token)}`);
    }
  } else if (values.barber) {
    const rows = await db
      .select({ id: schema.barbers.id, salonId: schema.barbers.salonId, salon: schema.salons.name })
      .from(schema.barbers)
      .innerJoin(schema.salons, eq(schema.salons.id, schema.barbers.salonId))
      .where(and(ilike(schema.barbers.firstName, values.barber), values.salon ? ilike(schema.salons.name, values.salon) : undefined));
    if (rows.length !== 1) throw new Error(`Barber « ${values.barber} » : ${rows.length} trouvé(s)${rows.length > 1 ? ' (précise --salon)' : ''}`);
    const b = rows[0]!;
    if (values.couper) {
      console.log(`${await revokeLinks(db, { role: 'barber', salonId: b.salonId, barberId: b.id })} lien(s) de ${values.barber} coupé(s).`);
    } else {
      if (!base) throw new Error('PUBLIC_BASE_URL manquante (ou --url)');
      const { token } = await createAccessLink(db, { role: 'barber', salonId: b.salonId, barberId: b.id, revokeOthers: true });
      console.log(`Nouveau lien de ${values.barber} (${b.salon}), l'ancien est coupé :\n${linkUrl(base, token)}`);
    }
  } else {
    console.error('Précise --liste, --barber <prénom> ou --gerant (voir l’en-tête de scripts/access-link.ts).');
    process.exitCode = 1;
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await client.end();
}
