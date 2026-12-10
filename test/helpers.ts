import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import type { GraphApi } from '../src/whatsapp/graph-api.js';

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
  let failNext = false;
  const api: GraphApi = {
    async sendMessage(phoneNumberId, payload) {
      if (failNext) {
        failNext = false;
        const { GraphApiError } = await import('../src/whatsapp/graph-api.js');
        throw new GraphApiError('Erreur simulée', 400, '131030');
      }
      sent.push({ phoneNumberId, payload });
      n += 1;
      return { wamid: `wamid.SORTANT${n}` };
    },
  };
  return { api, sent, failNextSend: () => (failNext = true) };
}

/** Webhook « message texte » tel que Meta l'envoie. */
export function textWebhook(opts: { phoneNumberId?: string; wamid?: string; from?: string; text?: string; name?: string } = {}) {
  const from = opts.from ?? '33600000001';
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA_ID',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550000000', phone_number_id: opts.phoneNumberId ?? '111111111' },
              contacts: [{ profile: { name: opts.name ?? 'Sami' }, wa_id: from }],
              messages: [
                {
                  from,
                  id: opts.wamid ?? 'wamid.ENTRANT1',
                  timestamp: '1765370000',
                  type: 'text',
                  text: { body: opts.text ?? 'Salut, je veux un RDV' },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

/** Webhook « clic sur un bouton ». */
export function buttonWebhook(opts: { id: string; title: string; wamid?: string; phoneNumberId?: string; from?: string }) {
  const from = opts.from ?? '33600000001';
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA_ID',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550000000', phone_number_id: opts.phoneNumberId ?? '111111111' },
              contacts: [{ profile: { name: 'Sami' }, wa_id: from }],
              messages: [
                {
                  context: { from: '15550000000', id: 'wamid.SORTANT1' },
                  from,
                  id: opts.wamid ?? 'wamid.CLIC1',
                  timestamp: '1765370100',
                  type: 'interactive',
                  interactive: { type: 'button_reply', button_reply: { id: opts.id, title: opts.title } },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

/** Webhook « statut » d'un message que nous avons envoyé. */
export function statusWebhook(opts: { wamid: string; status: string; phoneNumberId?: string; billable?: boolean }) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA_ID',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550000000', phone_number_id: opts.phoneNumberId ?? '111111111' },
              statuses: [
                {
                  id: opts.wamid,
                  status: opts.status,
                  timestamp: '1765370200',
                  recipient_id: '33600000001',
                  ...(opts.billable !== undefined
                    ? { pricing: { billable: opts.billable, pricing_model: 'PMP', category: 'service' } }
                    : {}),
                },
              ],
            },
          },
        ],
      },
    ],
  };
}
