/**
 * Crée (ou met à jour) un salon, un barber et son numéro WhatsApp, pour que le webhook sache
 * à quel barber appartient le numéro de test Meta. Relançable sans créer de doublon.
 *
 * Usage :
 *   npm run db:seed -- --phone-number-id 123456789 --display "+1 555 000 0000" --barber Karim --salon "Salon Test" [--waba 987654321] [--kind test]
 */
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { parseArgs } from 'node:util';
import { loadDotEnv } from '../config.js';
import * as schema from './schema.js';

loadDotEnv();

const { values } = parseArgs({
  options: {
    'phone-number-id': { type: 'string' },
    display: { type: 'string' },
    barber: { type: 'string' },
    salon: { type: 'string', default: 'Salon de test' },
    waba: { type: 'string' },
    kind: { type: 'string', default: 'test' },
  },
});

const phoneNumberId = values['phone-number-id'];
const display = values.display;
const barberName = values.barber;
const kind = values.kind as 'test' | 'coexistence' | 'sim_dediee';
if (!phoneNumberId || !display || !barberName) {
  console.error('Il faut --phone-number-id, --display et --barber (voir l\'en-tête de src/db/seed.ts).');
  process.exit(1);
}
if (!['test', 'coexistence', 'sim_dediee'].includes(kind)) {
  console.error('--kind doit valoir test, coexistence ou sim_dediee');
  process.exit(1);
}

const url = process.env.DATABASE_URL_MIGRATIONS?.trim() || process.env.DATABASE_URL?.trim();
if (!url) {
  console.error('DATABASE_URL_MIGRATIONS manquante (voir .env.example).');
  process.exit(1);
}
const client = postgres(url, { max: 1, prepare: false });
const db = drizzle({ client, schema });

try {
  const existing = await db.query.whatsappNumbers.findFirst({
    where: eq(schema.whatsappNumbers.phoneNumberId, phoneNumberId),
  });

  if (existing?.barberId) {
    await db.update(schema.barbers).set({ firstName: barberName }).where(eq(schema.barbers.id, existing.barberId));
    await db
      .update(schema.whatsappNumbers)
      .set({ displayPhoneNumber: display, wabaId: values.waba ?? existing.wabaId, kind, active: true })
      .where(eq(schema.whatsappNumbers.id, existing.id));
    console.log(`Numéro déjà présent : mis à jour (barber ${barberName}).`);
  } else if (existing) {
    console.error('Ce numéro est déjà rattaché à un salon (numéro unique) : rien modifié.');
    process.exitCode = 1;
  } else {
    await db.transaction(async (tx) => {
      const [salon] = await tx.insert(schema.salons).values({ name: values.salon ?? 'Salon de test' }).returning();
      if (!salon) throw new Error('Création du salon impossible');
      const [barber] = await tx
        .insert(schema.barbers)
        .values({ salonId: salon.id, firstName: barberName, status: 'salarie' })
        .returning();
      if (!barber) throw new Error('Création du barber impossible');
      await tx.insert(schema.whatsappNumbers).values({
        phoneNumberId,
        displayPhoneNumber: display,
        wabaId: values.waba ?? null,
        barberId: barber.id,
        kind,
      });
    });
    console.log(`Créé : salon « ${values.salon} », barber ${barberName}, numéro ${display}.`);
  }
} finally {
  await client.end();
}
