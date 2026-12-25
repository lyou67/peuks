/**
 * Essayer l'écran barber sur un téléphone, sans toucher à la version en ligne (`npm run essai`).
 *
 * Base en mémoire avec un salon inventé, effacée à l'arrêt. Ne lit pas `.env` : ni Supabase, ni
 * Meta, aucun message ne part. Le téléphone doit être sur le même Wi-Fi que l'ordinateur.
 *
 * On est connecté d'office comme gérant (tous les onglets) : quiconque est sur le même Wi-Fi peut
 * ouvrir ces pages, d'où les données inventées uniquement.
 */
import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { linkManagerBarber } from '../src/agenda/staff.js';
import { addDays, parisDate, parisDateTime } from '../src/agenda/time.js';
import { buildApp } from '../src/app.js';
import type { Db } from '../src/db/client.js';
import { installDemoAgenda } from '../src/db/demo-agenda.js';
import * as schema from '../src/db/schema.js';
import { createAccessLink, makeSessionValue, SESSION_COOKIE } from '../src/web/access.js';
import { createDryRunGraphApi } from '../src/whatsapp/dry-run.js';
import { createSender } from '../src/whatsapp/sender.js';

const PORT = Number(process.env.ESSAI_PORT ?? 3100);
const now = new Date();
const today = parisDate(now);

const pg = await PGlite.create({ extensions: { btree_gist } });
const pgDb = drizzle({ client: pg, schema });
await migrate(pgDb, { migrationsFolder: './drizzle' });
const db = pgDb as unknown as Db;

const [salon] = await db.insert(schema.salons).values({ name: "Salon d'essai" }).returning();
const addBarber = async (firstName: string, status: 'salarie' | 'loueur') => {
  const [b] = await db.insert(schema.barbers).values({ salonId: salon!.id, firstName, status }).returning();
  await installDemoAgenda(db, { barberId: b!.id, salonId: salon!.id, today });
  // La démo ferme le dimanche et le lundi : ouverts ici, pour qu'il y ait toujours une journée.
  await db.insert(schema.workingHours).values(
    [1, 7].flatMap((weekday) => [
      { barberId: b!.id, weekday, startTime: '10:00', endTime: '13:00' },
      { barberId: b!.id, weekday, startTime: '14:00', endTime: '19:00' },
    ]),
  );
  return b!;
};
const yanis = await addBarber('Yanis', 'salarie');
const karim = await addBarber('Karim', 'salarie');
await addBarber('Rayan', 'loueur');
await linkManagerBarber(db, { salonId: salon!.id, barberId: yanis.id, now });

const [number] = await db
  .insert(schema.whatsappNumbers)
  .values({ phoneNumberId: 'ESSAI', displayPhoneNumber: '+33 0 00 00 00 00', salonId: salon!.id, kind: 'test' })
  .returning();

const appointment = async (barberId: string, name: string, service: string, at: number, status: 'confirme' | 'non_confirme' = 'confirme') => {
  const found = (await db.select().from(schema.services)).find((s) => s.barberId === barberId && s.name === service)!;
  const [client] = await db
    .insert(schema.clients)
    .values({ whatsappNumberId: number!.id, waId: `336000000${String(Math.floor(Math.random() * 90) + 10)}${at}`, firstName: name })
    .returning();
  const start = parisDateTime(today, at);
  const [a] = await db
    .insert(schema.appointments)
    .values({
      barberId,
      clientId: client!.id,
      serviceId: found.id,
      startsAt: start,
      endsAt: new Date(start.getTime() + found.durationMinutes * 60_000),
      priceCents: found.priceCents,
      status,
    })
    .returning();
  return a!;
};
const first = await appointment(yanis.id, 'Sami', 'Coupe', 10 * 60);
await appointment(yanis.id, 'Mohamed-Amine', 'Coupe + barbe', 10 * 60 + 30);
await appointment(yanis.id, 'Lucas', 'Barbe', 11 * 60 + 30, 'non_confirme');
await appointment(yanis.id, 'Inès', 'Coupe', 14 * 60);
await appointment(yanis.id, 'Noah', 'Coupe + barbe', 17 * 60);
await appointment(karim.id, 'Adam', 'Coupe', 15 * 60);

// Des suppléments, et trois « Fini » d'avant : de quoi voir une durée proposée sur le planning de Yanis.
await db.insert(schema.supplements).values([
  { barberId: yanis.id, name: 'Contours', durationMinutes: 10, priceCents: 500 },
  { barberId: yanis.id, name: 'Barbe', durationMinutes: 20, priceCents: 1000, sortOrder: 1 },
]);
for (const daysAgo of [1, 2, 3]) {
  const past = await appointment(yanis.id, 'Hugo', 'Coupe', 12 * 60);
  const start = parisDateTime(addDays(today, -daysAgo), 12 * 60);
  const end = new Date(start.getTime() + 30 * 60_000);
  await db
    .update(schema.appointments)
    .set({ startsAt: start, endsAt: end, status: 'honore', finishedAt: new Date(start.getTime() + 40 * 60_000), measuredMinutes: 40 })
    .where(eq(schema.appointments.id, past.id));
}

const sessionSecret = randomBytes(32).toString('hex');
const link = await createAccessLink(db, { role: 'gerant', salonId: salon!.id });

const app = buildApp({
  db,
  sender: createSender(db, createDryRunGraphApi(() => {})),
  metaAppSecret: 'essai',
  whatsappVerifyToken: randomBytes(16).toString('hex'),
  sessionSecret,
  logLevel: 'error',
});
// Connecté d'office : pas de lien à recopier sur le téléphone, ni dans l'app installée.
app.addHook('onRequest', async (req) => {
  if (req.url.startsWith('/ecran')) req.headers.cookie = `${SESSION_COOKIE}=${makeSessionValue(sessionSecret, link.id, new Date()).value}`;
});
// La page de retard d'un client, pour vérifier qu'elle, on peut toujours la zoomer.
app.get('/essai-client', async (_req, reply) => reply.redirect(`/r/${first.publicToken}`, 303));

await app.listen({ port: PORT, host: '0.0.0.0' });

const addresses = Object.values(networkInterfaces())
  .flat()
  .filter((i) => i && i.family === 'IPv4' && !i.internal)
  .map((i) => i!.address);
console.log('\nServeur d’essai (base en mémoire, données inventées). Ctrl+C pour arrêter.\n');
for (const ip of addresses) {
  console.log(`  Écran barber       http://${ip}:${PORT}/ecran`);
  console.log(`  Page d'un client   http://${ip}:${PORT}/essai-client\n`);
}
if (addresses.length === 0) console.log(`  Pas de réseau trouvé. Sur cet ordinateur : http://localhost:${PORT}/ecran\n`);
