/**
 * Simule un client WhatsApp SANS téléphone : envoie au serveur local un faux webhook,
 * signé avec META_APP_SECRET exactement comme le ferait Meta.
 *
 * Le serveur doit tourner (npm run dev). Exemples :
 *   npm run simulate -- texte "Salut, t'as de la place samedi ?"
 *   npm run simulate -- bouton reserver        (ou modifier, annuler)
 *   npm run simulate -- texte "Salut" --doublon   (envoie 2 fois le même webhook : test d'idempotence)
 *
 * Options :
 *   --from 33700000001          numéro du faux client (par défaut un faux numéro)
 *   --nom Sami                  prénom du faux client
 *   --phone-number-id 123…      numéro Meta visé (par défaut : le seul numéro actif en base)
 *   --url http://localhost:3000/webhook
 */
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { eq } from 'drizzle-orm';
import { loadDotEnv } from '../src/config.js';
import { createDb } from '../src/db/client.js';
import { whatsappNumbers } from '../src/db/schema.js';
import { MENU_BUTTONS } from '../src/messages/fr.js';
import { buttonWebhook, nowTs, textWebhook } from '../src/whatsapp/fake-webhooks.js';
import { signBody } from '../src/whatsapp/signature.js';

loadDotEnv();

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    from: { type: 'string', default: '33700000001' },
    nom: { type: 'string', default: 'Client Simulé' },
    'phone-number-id': { type: 'string' },
    url: { type: 'string' },
    doublon: { type: 'boolean', default: false },
  },
});

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

const [kind, arg] = positionals;
if (kind !== 'texte' && kind !== 'bouton') {
  stop('Usage : npm run simulate -- texte "ton message"   |   npm run simulate -- bouton reserver|modifier|annuler');
}

const secret = process.env.META_APP_SECRET?.trim();
if (!secret) stop('META_APP_SECRET est vide dans .env : le serveur refuserait la signature.');

async function resolvePhoneNumberId(): Promise<string> {
  if (values['phone-number-id']) return values['phone-number-id'];
  const url = process.env.DATABASE_URL?.trim();
  if (!url) stop('DATABASE_URL manquante : passe --phone-number-id.');
  const { db, close } = createDb(url);
  try {
    const rows = await db
      .select({ id: whatsappNumbers.phoneNumberId })
      .from(whatsappNumbers)
      .where(eq(whatsappNumbers.active, true));
    if (rows.length !== 1) stop(`${rows.length} numéros actifs en base : précise --phone-number-id.`);
    return rows[0]!.id;
  } finally {
    await close();
  }
}

const phoneNumberId = await resolvePhoneNumberId();
const common = { phoneNumberId, from: values.from, name: values.nom, wamid: `wamid.SIMU.${randomUUID()}`, timestamp: nowTs() };

let payload;
if (kind === 'texte') {
  payload = textWebhook({ ...common, text: arg ?? 'Salut' });
} else {
  const wanted = (arg ?? '').toLowerCase();
  const button = MENU_BUTTONS.find((b) => b.id === wanted || b.id === `menu_${wanted}`);
  if (!button) stop(`Bouton inconnu « ${arg ?? ''} ». Choix : ${MENU_BUTTONS.map((b) => b.id.replace('menu_', '')).join(', ')}`);
  payload = buttonWebhook({ ...common, id: button.id, title: button.title });
}

const body = JSON.stringify(payload);
const url = values.url ?? `http://localhost:${process.env.PORT ?? 3000}/webhook`;

for (let i = 1; i <= (values.doublon ? 2 : 1); i++) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signBody(body, secret) },
      body,
    });
    console.log(`Envoi ${i} → HTTP ${res.status} ${await res.text()}`);
  } catch {
    stop(`Impossible de joindre ${url}. Le serveur tourne-t-il (npm run dev) ?`);
  }
}
console.log('Regarde le terminal du serveur pour voir la réponse du bot.');
