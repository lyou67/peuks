/**
 * Le formulaire de réservation d'un vrai numéro. Sans --appliquer : montre ce qui serait fait.
 *
 *   npm run formulaire -- statut
 *   npm run formulaire -- publier --numero 33612345678 --appliquer    clé + formulaire + publication
 *   npm run formulaire -- activer --salon "Chez Yanis" --appliquer    le bot envoie le formulaire
 *   npm run formulaire -- boutons --salon "Chez Yanis" --appliquer    retour aux boutons
 *   npm run formulaire -- logo --salon "Chez Yanis" --fichier logo.png --appliquer
 *
 * « publier » marche sur un nouveau compte WhatsApp ou un nouveau numéro, et peut être relancé : il ne
 * refait que ce qui manque. Avant : le numéro est branché en base, le serveur est en ligne avec
 * FLOW_PRIVATE_KEY (la même clé que dans .env). Un formulaire publié ne se modifie plus : si les écrans
 * changent, relancer « publier » en crée un nouveau, et le bot envoie le nouveau.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { eq, ilike, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { FORM_PATH } from '../src/app.js';
import type { Db } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { encryptAsPhone, publicPem } from '../src/flows/crypto.js';
import { FORM_JSON } from '../src/flows/form.js';
import { signBody } from '../src/whatsapp/signature.js';
import { env, findFlow, flowKey, graph, hasPublicKey, sendPublicKey, uploadForm, type Obj } from './meta-flows.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    numero: { type: 'string' },
    salon: { type: 'string' },
    fichier: { type: 'string' },
    waba: { type: 'string' },
    appliquer: { type: 'boolean', default: false },
  },
});
const command = positionals[0] ?? 'statut';
const apply = values.appliquer;
const { salons, barbers, whatsappNumbers, salonLogos } = schema;

const client = postgres(process.env.DATABASE_URL_MIGRATIONS?.trim() || env('DATABASE_URL'), { max: 1, prepare: false });
const db = drizzle({ client, schema }) as unknown as Db;
/** Annonce une étape ; ne la fait qu'avec --appliquer. */
async function step(label: string, run: () => Promise<unknown>): Promise<void> {
  if (apply) await run();
  console.log(`${apply ? '✅' : '•'} ${label}`);
}

async function findSalon() {
  if (!values.salon) throw new Error('Précise --salon "Nom du salon"');
  const rows = await db.select().from(salons).where(ilike(salons.name, values.salon));
  if (rows.length !== 1) throw new Error(`Salon « ${values.salon} » : ${rows.length} trouvé(s)`);
  return rows[0]!;
}

const numbersOf = () =>
  db
    .select({ number: whatsappNumbers, salon: salons, barber: barbers.firstName })
    .from(whatsappNumbers)
    .leftJoin(barbers, eq(barbers.id, whatsappNumbers.barberId))
    .innerJoin(salons, eq(salons.id, sql`coalesce(${whatsappNumbers.salonId}, ${barbers.salonId})`))
    .where(eq(whatsappNumbers.active, true))
    .orderBy(salons.name);

/** Le serveur en ligne sait-il lire nos formulaires ? Même contrôle que Meta (« ping »). */
async function checkServer(endpoint: string): Promise<void> {
  const phone = encryptAsPhone({ version: '3.0', action: 'ping' }, publicPem(flowKey()));
  const raw = JSON.stringify(phone.payload);
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(raw, env('META_APP_SECRET')) },
    body: raw,
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) throw new Error("Le serveur en ligne n'a pas encore le formulaire : mets le code en ligne avec FLOW_PRIVATE_KEY sur Railway");
  if (res.status === 421) throw new Error("FLOW_PRIVATE_KEY n'est pas la même dans .env et sur Railway");
  if (res.status !== 200) throw new Error(`Le serveur en ligne répond ${res.status} au contrôle du formulaire`);
  phone.read(await res.text());
}

async function publish(): Promise<void> {
  const wanted = values.numero?.replace(/\D/g, '');
  if (!wanted) throw new Error('Précise --numero 33612345678');
  const rows = await numbersOf();
  const found = rows.find((r) => r.number.displayPhoneNumber.replace(/\D/g, '') === wanted || r.number.phoneNumberId === wanted);
  if (!found) throw new Error('Ce numéro n’est pas branché en base (npm run salon:installer d’abord)');
  const { number, salon } = found;
  const waba = values.waba ?? number.wabaId ?? env('WHATSAPP_WABA_ID');
  const phones = (await graph(`${waba}/phone_numbers?fields=id`)).data as Obj[];
  if (!phones.some((p) => p.id === number.phoneNumberId)) throw new Error('Ce numéro n’est pas sur ce compte WhatsApp (précise --waba <id du compte>)');

  const endpoint = `${env('PUBLIC_BASE_URL').replace(/\/+$/, '')}${FORM_PATH}`;
  console.log(`${salon.name}, numéro finissant par ${wanted.slice(-2)}\nAdresse du serveur : ${endpoint}`);
  const key = flowKey();
  await checkServer(endpoint);
  console.log('✅ Le serveur en ligne répond, avec la bonne clé');

  if (await hasPublicKey(number.phoneNumberId, key)) console.log('✅ Clé publique déjà chez Meta');
  else await step('Envoyer la clé publique à Meta', () => sendPublicKey(number.phoneNumberId, key));

  // Le nom porte une empreinte des écrans : même contenu, même formulaire.
  const name = `peuks_rdv_${createHash('sha256').update(JSON.stringify(FORM_JSON) + endpoint).digest('hex').slice(0, 8)}`;
  const flow = await findFlow(waba, name);
  let id: string | undefined = flow?.id;
  if (flow?.status === 'PUBLISHED') console.log(`✅ Formulaire déjà publié (${name})`);
  else {
    await step(`Créer le formulaire ${name} et y mettre les écrans`, async () => {
      id = await uploadForm(waba, name, endpoint, flow);
    });
    await step('Le publier (définitif : un formulaire publié ne se modifie plus)', () => graph(`${id}/publish`, { json: {} }));
  }
  if (number.flowId === id && id) console.log('✅ Déjà enregistré sur ce numéro');
  else await step('L’enregistrer sur ce numéro en base', () => db.update(whatsappNumbers).set({ flowId: id!, wabaId: waba }).where(eq(whatsappNumbers.id, number.id)));
  console.log(
    salon.bookingFormEnabled
      ? 'Le salon est déjà en mode formulaire.'
      : `Rien ne change pour les clients tant que le salon est en mode boutons. Ensuite : npm run formulaire -- activer --salon "${salon.name}" --appliquer`,
  );
}

try {
  switch (command) {
    case 'statut':
      for (const { number, salon, barber } of await numbersOf()) {
        const mode = !salon.bookingFormEnabled ? 'boutons' : number.flowId ? 'FORMULAIRE' : 'boutons (formulaire activé, mais pas publié sur ce numéro)';
        console.log(`${salon.name}${barber ? ` · ${barber}` : ''} · numéro finissant par ${number.displayPhoneNumber.slice(-2)} : ${mode}`);
      }
      break;
    case 'publier':
      await publish();
      break;
    case 'activer':
    case 'boutons': {
      const salon = await findSalon();
      const on = command === 'activer';
      const mine = (await numbersOf()).filter((r) => r.salon.id === salon.id);
      if (on && !mine.some((r) => r.number.flowId)) throw new Error('Aucun numéro de ce salon n’a de formulaire publié : lance « publier » d’abord');
      await step(`${salon.name} : ${on ? 'réservation par le formulaire' : 'retour aux boutons'}`, () =>
        db.update(salons).set({ bookingFormEnabled: on }).where(eq(salons.id, salon.id)),
      );
      break;
    }
    case 'logo': {
      const salon = await findSalon();
      if (!values.fichier) throw new Error('Précise --fichier logo.png');
      const data = readFileSync(values.fichier);
      const type = data.subarray(1, 4).toString('latin1') === 'PNG' ? 'image/png' : data[0] === 0xff && data[1] === 0xd8 ? 'image/jpeg' : null;
      if (!type) throw new Error('Le logo doit être un PNG ou un JPEG');
      if (data.length > 290_000) throw new Error('Logo trop lourd : 290 ko au plus');
      const row = { type, data: data.toString('base64') } as const;
      await step(`${salon.name} : logo de la bannière (visible dans les 10 minutes)`, () =>
        db.insert(salonLogos).values({ salonId: salon.id, ...row }).onConflictDoUpdate({ target: salonLogos.salonId, set: row }),
      );
      break;
    }
    default:
      throw new Error('Commande : statut, publier, activer, boutons ou logo');
  }
  if (!apply && command !== 'statut') console.log('\nRien n’a été fait. Ajoute --appliquer pour le faire.');
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await client.end({ timeout: 5 });
}
