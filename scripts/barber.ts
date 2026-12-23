/**
 * Ce que seul Peuks peut faire sur un salon (CLAUDE.md §5). Aucune de ces actions n'existe dans
 * l'app pour un loueur.
 *
 * Usage (ajoute --salon "Nom du salon" s'il y en a plusieurs) :
 *   npm run salon:gerant -- --barber Karim                  relie le gérant à la fiche de Karim
 *   npm run barber:lien -- --barber Younes                  crée ou renouvelle son lien (coupe l'ancien)
 *   npm run barber:statut -- --barber Younes --statut loueur|salarie|apprenti
 *   npm run barber:depart -- --barber Younes                il ne travaille plus ici
 *   npm run barber:depart -- --barber Younes --retour       il revient
 *
 * Écrit dans la base du `.env` (DATABASE_URL_MIGRATIONS). Le lien n'est affiché qu'ici, dans le
 * terminal, et une seule fois : rien n'est loggué.
 */
import { and, ilike, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { parseArgs } from 'node:util';
import { bringBack, linkManagerBarber, removeFromTeam, setBarberStatus } from '../src/agenda/staff.js';
import { parisDate } from '../src/agenda/time.js';
import { loadDotEnv } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { jourLong, heure } from '../src/messages/fr.js';
import { createAccessLink, linkUrl } from '../src/web/access.js';

loadDotEnv();

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    barber: { type: 'string' },
    salon: { type: 'string' },
    statut: { type: 'string' },
    retour: { type: 'boolean', default: false },
    url: { type: 'string' },
  },
});
const command = positionals[0];

const dbUrl = process.env.DATABASE_URL_MIGRATIONS?.trim() || process.env.DATABASE_URL?.trim();
if (!dbUrl) {
  console.error('DATABASE_URL_MIGRATIONS manquante (voir .env.example).');
  process.exit(1);
}
const client = postgres(dbUrl, { max: 1, prepare: false });
const db = drizzle({ client, schema }) as unknown as Db;

async function findBarber() {
  if (!values.barber) throw new Error('Précise --barber <prénom>.');
  const rows = await db
    .select({ barber: schema.barbers, salon: schema.salons.name })
    .from(schema.barbers)
    .innerJoin(schema.salons, eq(schema.salons.id, schema.barbers.salonId))
    .where(and(ilike(schema.barbers.firstName, values.barber), values.salon ? ilike(schema.salons.name, values.salon) : undefined));
  if (rows.length !== 1) throw new Error(`Barber « ${values.barber} » : ${rows.length} trouvé(s)${rows.length > 1 ? ' (précise --salon)' : ''}`);
  return { ...rows[0]!.barber, salonName: rows[0]!.salon };
}

try {
  if (!['gerant', 'lien', 'statut', 'depart'].includes(command ?? '')) {
    throw new Error('Commande : gerant, lien, statut ou depart (voir l’en-tête de scripts/barber.ts).');
  }
  const b = await findBarber();
  const now = new Date();

  if (command === 'gerant') {
    const r = await linkManagerBarber(db, { salonId: b.salonId, barberId: b.id, now });
    console.log(`${b.salonName} : le gérant est maintenant relié à la fiche de ${b.firstName} (il coupe).`);
    if (r.revokedLinks > 0) console.log(`${r.revokedLinks} ancien(s) lien(s) barber de ${b.firstName} coupé(s) : il garde celui du gérant.`);
    if (r.phoneConflict) console.log('⚠️ Le numéro perso du gérant et celui de la fiche diffèrent : à corriger dans l’app (Bilan ou Retards).');
    console.log(`Lien du gérant, si besoin : npm run access:link -- --gerant --salon "${b.salonName}"`);
  } else if (command === 'lien') {
    const base = values.url?.trim() || process.env.PUBLIC_BASE_URL?.trim();
    if (!base) throw new Error('PUBLIC_BASE_URL manquante (ou --url)');
    if (!b.active) throw new Error(`${b.firstName} ne travaille plus ici : npm run barber:depart -- --barber ${b.firstName} --retour`);
    const { token } = await createAccessLink(db, { role: 'barber', salonId: b.salonId, barberId: b.id, revokeOthers: true });
    console.log(`Nouveau lien de ${b.firstName} (${b.salonName}), l'ancien est coupé :\n${linkUrl(base, token)}`);
  } else if (command === 'statut') {
    const status = values.statut;
    if (status !== 'salarie' && status !== 'apprenti' && status !== 'loueur') throw new Error('Précise --statut salarie, apprenti ou loueur.');
    const r = await setBarberStatus(db, { barberId: b.id, status, now });
    console.log(`${b.firstName} (${b.salonName}) : ${r.previous} → ${status}.`);
    if (status === 'loueur' && r.previous !== 'loueur') {
      console.log(`${r.revokedLinks} lien(s) coupé(s) : le gérant a pu les voir. Envoie-lui un nouveau lien :`);
      console.log(`  npm run barber:lien -- --barber ${b.firstName} --salon "${b.salonName}"`);
      if (b.personalPhone) console.log(`Vérifie que le numéro perso enregistré (se terminant par ${b.personalPhone.slice(-2)}) est bien le sien : le gérant a pu le saisir.`);
      const own = await db.select({ id: schema.whatsappNumbers.id }).from(schema.whatsappNumbers).where(eq(schema.whatsappNumbers.barberId, b.id));
      if (own.length === 0) console.log('Il n’a pas de numéro Peuks à lui : sur le numéro du salon, un loueur n’est pas proposé.');
    }
    if (r.previous === 'loueur' && status !== 'loueur') console.log('⚠️ Le gérant voit désormais son planning, passé compris.');
  } else if (values.retour) {
    await bringBack(db, b.id);
    console.log(`${b.firstName} est de retour. Envoie-lui un nouveau lien : npm run barber:lien -- --barber ${b.firstName} --salon "${b.salonName}"`);
  } else {
    const r = await removeFromTeam(db, { barberId: b.id, now });
    if (r.ok) console.log(`${b.firstName} (${b.salonName}) ne travaille plus ici : plus proposé, accès coupé, historique gardé.`);
    else {
      console.log(`Impossible : ${r.upcoming.length} RDV à venir.`);
      for (const a of r.upcoming) console.log(`  • ${jourLong(parisDate(a.startsAt))} à ${heure(a.startsAt)} · ${a.clientFirstName ?? 'Client'}`);
      process.exitCode = 1;
    }
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await client.end();
}
