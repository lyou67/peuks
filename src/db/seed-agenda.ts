/**
 * Installe l'agenda de démonstration de Karim (voir src/db/demo-agenda.ts) :
 * 3 prestations, mardi → samedi 10h-13h et 14h-19h, jour off le jeudi qui vient,
 * créneau bloqué le mercredi qui vient de 15h à 16h, fiche du salon de démo (accès, paiement,
 * tarifs, âge minimum, règle de retard). Relançable sans doublon.
 *
 * Il faut d'abord avoir branché le numéro sur le barber (npm run db:seed).
 *
 * Usage :
 *   npm run db:seed-agenda                                   (le barber du seul numéro actif)
 *   npm run db:seed-agenda -- --barber Karim --adresse "12 rue Oberkampf, 75011 Paris"
 *   npm run db:seed-agenda -- --avis "https://g.page/r/…/review"   (lien d'avis Google du salon)
 *   npm run db:seed-agenda -- --sans-fiche                   (ne touche pas à la fiche du salon)
 */
import { and, eq, isNotNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { parseArgs } from 'node:util';
import postgres from 'postgres';
import { parisDate } from '../agenda/time.js';
import { loadDotEnv } from '../config.js';
import { DEMO_SALON_PROFILE, DEMO_SERVICES, installDemoAgenda } from './demo-agenda.js';
import * as schema from './schema.js';

loadDotEnv();

const { values } = parseArgs({
  options: {
    barber: { type: 'string' },
    adresse: { type: 'string' },
    avis: { type: 'string' },
    'sans-fiche': { type: 'boolean', default: false },
  },
});

if (values.avis !== undefined && !/^https:\/\/\S+$/.test(values.avis)) {
  console.error('--avis doit être un lien qui commence par https:// (sans espace).');
  process.exit(1);
}
const withProfile = !values['sans-fiche'];

const url = process.env.DATABASE_URL_MIGRATIONS?.trim() || process.env.DATABASE_URL?.trim();
if (!url) {
  console.error('DATABASE_URL_MIGRATIONS manquante (voir .env.example).');
  process.exit(1);
}
const client = postgres(url, { max: 1, prepare: false });
const db = drizzle({ client, schema });

try {
  const rows = values.barber
    ? await db
        .select({ id: schema.barbers.id, salonId: schema.barbers.salonId, firstName: schema.barbers.firstName })
        .from(schema.barbers)
        .where(and(eq(schema.barbers.firstName, values.barber), eq(schema.barbers.active, true)))
    : await db
        .select({ id: schema.barbers.id, salonId: schema.barbers.salonId, firstName: schema.barbers.firstName })
        .from(schema.whatsappNumbers)
        .innerJoin(schema.barbers, eq(schema.barbers.id, schema.whatsappNumbers.barberId))
        .where(and(eq(schema.whatsappNumbers.active, true), isNotNull(schema.whatsappNumbers.barberId)));

  if (rows.length !== 1) {
    console.error(
      rows.length === 0
        ? 'Aucun barber trouvé. Lance d’abord npm run db:seed (ou précise --barber).'
        : `${rows.length} barbers trouvés : précise --barber <prénom>.`,
    );
    process.exitCode = 1;
  } else {
    const barber = rows[0]!;
    const { dayOff, blockedDay } = await installDemoAgenda(db, {
      barberId: barber.id,
      salonId: barber.salonId,
      today: parisDate(new Date()),
      ...(values.adresse !== undefined ? { address: values.adresse } : {}),
      ...(values.avis !== undefined ? { reviewUrl: values.avis } : {}),
      withProfile,
    });
    console.log(`Agenda de ${barber.firstName} installé :`);
    for (const s of DEMO_SERVICES) console.log(`  • ${s.name} — ${s.durationMinutes} min — ${s.priceCents / 100} €`);
    console.log('  • Du mardi au samedi, 10h-13h et 14h-19h');
    console.log(`  • Jour off : ${dayOff}`);
    console.log(`  • Créneau bloqué : ${blockedDay} de 15h à 16h`);
    if (values.adresse !== undefined) console.log(`  • Adresse du salon : ${values.adresse}`);
    if (withProfile) {
      const f = DEMO_SALON_PROFILE;
      console.log(`  • Fiche du salon : ${f.accessInfo} · ${f.paymentMethods} · enfants dès ${f.childMinAge} ans · tarifs et règle de retard`);
    }
    if (values.avis !== undefined) console.log(`  • Lien d'avis Google : ${values.avis}`);
  }
} finally {
  await client.end();
}
