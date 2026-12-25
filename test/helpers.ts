import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { GraphApiError, type GraphApi } from '../src/whatsapp/graph-api.js';

export { buttonWebhook, clickWebhook, listWebhook, statusWebhook, textWebhook } from '../src/whatsapp/fake-webhooks.js';

/** Vrai Postgres en mémoire, avec les VRAIES migrations du dossier ./drizzle. */
export async function createTestDb(): Promise<{ db: Db; pg: PGlite }> {
  const pg = await PGlite.create({ extensions: { btree_gist } });
  const db = drizzle({ client: pg, schema });
  await migrate(db, { migrationsFolder: './drizzle' });
  return { db: db as unknown as Db, pg };
}

/** Un salon + un barber + son numéro WhatsApp de test. */
export async function seedBarber(db: Db, opts: { phoneNumberId?: string; firstName?: string } = {}) {
  const [salon] = await db.insert(schema.salons).values({ name: 'Salon Test' }).returning();
  const [barber] = await db
    .insert(schema.barbers)
    .values({ salonId: salon!.id, firstName: opts.firstName ?? 'Karim', status: 'salarie' })
    .returning();
  const [number] = await db
    .insert(schema.whatsappNumbers)
    .values({
      phoneNumberId: opts.phoneNumberId ?? '111111111',
      displayPhoneNumber: '+1 555 000 0000',
      barberId: barber!.id,
      kind: 'test',
    })
    .returning();
  return { salon: salon!, barber: barber!, number: number! };
}

/** Faux Meta : enregistre les messages « envoyés » au lieu d'appeler Internet. */
export function fakeGraphApi() {
  const sent: { phoneNumberId: string; payload: Record<string, unknown> }[] = [];
  let n = 0;
  let failNext: string | false = false;
  const api: GraphApi = {
    async sendMessage(phoneNumberId, payload) {
      if (failNext) {
        const code = failNext;
        failNext = false;
        throw new GraphApiError('Erreur simulée', 400, code);
      }
      sent.push({ phoneNumberId, payload });
      n += 1;
      return { wamid: `wamid.SORTANT${n}`, simulated: false };
    },
  };
  return { api, sent, failNextSend: (code = '131030') => (failNext = code) };
}
