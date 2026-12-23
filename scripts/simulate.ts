/**
 * Simule un client WhatsApp SANS téléphone : envoie au serveur local un faux webhook,
 * signé avec META_APP_SECRET exactement comme le ferait Meta.
 *
 * Le serveur doit tourner (npm run dev) avec WHATSAPP_DRY_RUN=true. Exemples :
 *   npm run simulate -- texte "Salut, t'as de la place samedi ?"
 *   npm run simulate -- choix 2              (clique sur la 2e option du dernier message reçu)
 *   npm run simulate -- choix "Coupe"        (ou sur l'option qui porte ce titre)
 *   npm run simulate -- bouton reserver      (anciens boutons du menu : reserver, modifier, annuler)
 *   npm run simulate -- viens                (« Je viens » sur le rappel ou le message de 10h reçu)
 *   npm run simulate -- annule               (« J'annule » sur ce même message)
 *   npm run simulate -- prends               (« Je la prends » sur une offre de place libérée)
 *   npm run simulate -- rappeler             (avance à MAINTENANT les rappels de la veille planifiés : un RDV de demain,
 *                                             pris avant l'heure d'envoi, reçoit son rappel tout de suite)
 *   npm run simulate -- texte "Salut" --doublon   (envoie 2 fois le même webhook : test d'idempotence)
 *
 * Retards et imprévu (étape 4C) :
 *   npm run simulate -- retard +20           (le barber clique +20 ; aussi +10, -10, heure)
 *   npm run simulate -- alertes              (les alertes de retard partent sans attendre les 2 min)
 *   npm run simulate -- page                 (lien de la page « est-ce que mon barber a du retard ? » de ce client)
 *   npm run simulate -- verif                (envoie « T'es à l'heure ? » au barber, ou dit pourquoi ça ne part pas)
 *   npm run simulate -- barber "+10"         (clique, en tant que barber, sur le dernier message reçu sur son perso)
 *   npm run simulate -- retard-client        (le client écrit « j'ai du retard » ; puis : choix "10 min")
 *   npm run simulate -- barber "Je le prends"   (ou "Après le suivant", "Il reprend RDV")
 *   npm run simulate -- delai                (les 5 min passent sans réponse du barber)
 *   npm run simulate -- imprevu 14:00 19:00  (imprévu aujourd'hui sur cette plage ; ou : imprevu journee)
 *   npm run simulate -- statut dernier --pricing utility    (statut Meta avec facturation, voir plus bas)
 *
 * Report vers un collègue (étape 5bis) :
 *   npm run simulate -- collegue             (Rayan rejoint le salon, sans numéro à lui : même conversation)
 *   npm run simulate -- collegue numero      (Rayan a son propre numéro : parcours « lien wa.me »)
 *   npm run simulate -- complet              (remplit le prochain jour de travail de ton barber)
 *   npm run simulate -- texte "Salut"  puis  choix "Coupe", choix <jour « complet · Rayan dispo »>, choix <heure>, choix "Oui"
 *   npm run simulate -- lien                 (ouvre le lien « Écrire à Rayan » : envoie le code sur son numéro)
 *   npm run simulate -- collegue retirer     (enlève Rayan et les faux RDV)
 * Attention : ces commandes écrivent dans la base de .env. Après « lien », « choix » répond à Rayan ;
 * « texte » repart sur le numéro de ton barber.
 *
 * Bilan du dimanche (étape 5) :
 *   npm run simulate -- bilan                (envoie tout de suite le bilan du salon, semaine en cours)
 *
 * « statut » simule le webhook de statut que Meta envoie après chaque message, avec l'objet
 * `pricing` (source de vérité du coût). Cible : « dernier » (le dernier message envoyé par le bot)
 * ou un wamid. Options : --statut sent|delivered|read|failed (défaut delivered) et
 * --pricing gratuit|service|utility|marketing (défaut : gratuit) :
 *   gratuit   = message libre dans les 1 000 gratuits du mois (free_customer_service, free_tier)
 *   service   = message libre au-delà des 1 000 gratuits (regular, service) → payant
 *   utility   = modèle utility (regular, utility) → payant
 *   marketing = modèle reclassé marketing par Meta (regular, marketing) → payant, plus cher
 * Puis : npm run couts
 *
 * Les options sont numérotées dans le terminal du serveur. « choix » relit le fichier
 * .simulation/ que le serveur écrit en mode simulation.
 *
 * Options :
 *   --from 33700000001          numéro du faux client (par défaut un faux numéro ; change-le pour jouer un 2e client)
 *   --nom Sami                  prénom du faux client
 *   --phone-number-id 123…      numéro Meta visé (par défaut : le seul numéro actif en base)
 *   --url http://localhost:3000/webhook
 */
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { loadDotEnv } from '../src/config.js';
import { createDb, type Db } from '../src/db/client.js';
import {
  barberPersonalPhone,
  numberByDisplay,
  removeSimulatedColleague,
  simulateColleague,
  simulateFullDay,
  simulateAlertsNow,
  simulateCheckin,
  simulateDelay,
  simulateImprevu,
  simulateLateTimeout,
  simulatePublicPage,
  simulateSummary,
} from '../src/whatsapp/simulate-actions.js';
import { jobs, outboundMessages, whatsappNumbers } from '../src/db/schema.js';
import { REMINDER_JOB } from '../src/reminders/jobs.js';
import { MENU_BUTTONS } from '../src/messages/fr.js';
import { buttonWebhook, clickWebhook, nowTs, PRICING_PRESETS, statusWebhook, textWebhook } from '../src/whatsapp/fake-webhooks.js';
import { signBody } from '../src/whatsapp/signature.js';
import { parseWaMeLink, pickOption, readLastLink, readLastNumber, readLastOptions } from '../src/whatsapp/simulation.js';

loadDotEnv();

// « -10 » est une valeur, pas une option : on le protège de parseArgs.
const MINUS_TEN = '\u0000-10';
const { values, positionals: rawPositionals } = parseArgs({
  args: process.argv.slice(2).map((a) => (a === '-10' ? MINUS_TEN : a)),
  allowPositionals: true,
  options: {
    from: { type: 'string', default: '33700000001' },
    nom: { type: 'string', default: 'Client Simulé' },
    'phone-number-id': { type: 'string' },
    url: { type: 'string' },
    doublon: { type: 'boolean', default: false },
    statut: { type: 'string', default: 'delivered' },
    pricing: { type: 'string', default: 'gratuit' },
  },
});

const positionals = rawPositionals.map((a) => (a === MINUS_TEN ? '-10' : a));

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

const [kind, arg] = positionals;
const SHORTCUTS = { viens: 'Je viens', annule: "J'annule", prends: 'Je la prends' } as const;
/** Commandes qui agissent directement sur la base ; le serveur envoie ensuite les messages. */
const DB_COMMANDS = ['retard', 'alertes', 'page', 'verif', 'delai', 'imprevu', 'bilan', 'collegue', 'complet'];
const WEBHOOK_COMMANDS = ['texte', 'bouton', 'choix', 'statut', 'retard-client', 'barber', 'lien', ...Object.keys(SHORTCUTS)];
if (!kind || !(kind === 'rappeler' || DB_COMMANDS.includes(kind) || WEBHOOK_COMMANDS.includes(kind))) {
  stop(
    [
      'Usage : npm run simulate -- texte "ton message"   |   choix <numéro>   |   viens | annule | prends   |   rappeler   |   bouton reserver|modifier|annuler',
      '        retard +10|+20|-10|heure   |   alertes   |   page   |   verif   |   barber "<bouton>"   |   retard-client   |   delai   |   imprevu 14:00 19:00|journee',
      '        bilan   |   statut dernier|<wamid> [--pricing gratuit|service|utility|marketing]',
      '        collegue [numero|retirer]   |   complet   |   lien',
    ].join('\n'),
  );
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
    // Le faux numéro du collègue (« collegue numero ») ne compte pas.
    const real = rows.filter((r) => !r.id.startsWith('SIMU-'));
    if (real.length !== 1) stop(`${real.length} numéros actifs en base : précise --phone-number-id.`);
    return real[0]!.id;
  } finally {
    await close();
  }
}

/** wamid du dernier message envoyé par le bot (en simulation : « wamid.SIMU… »). */
async function lastOutboundWamid(): Promise<string> {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) stop('DATABASE_URL manquante : passe le wamid à la place de « dernier ».');
  const { db, close } = createDb(url);
  try {
    const [row] = await db
      .select({ wamid: outboundMessages.wamid })
      .from(outboundMessages)
      .where(isNotNull(outboundMessages.wamid))
      .orderBy(desc(outboundMessages.createdAt))
      .limit(1);
    if (!row?.wamid) stop('Aucun message envoyé par le bot pour l’instant.');
    return row.wamid;
  } finally {
    await close();
  }
}

/** « rappeler » : les rappels de la veille planifiés partent tout de suite (le serveur doit tourner). */
async function bringRemindersForward(): Promise<void> {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) stop('DATABASE_URL manquante.');
  const { db, close } = createDb(url);
  try {
    const rows = await db
      .update(jobs)
      .set({ runAt: new Date() })
      .where(and(eq(jobs.type, REMINDER_JOB), eq(jobs.status, 'a_faire')))
      .returning({ id: jobs.id });
    console.log(`${rows.length} rappel(s) de la veille avancé(s) à maintenant. Le rappel ne part que si le RDV est bien DEMAIN.`);
  } finally {
    await close();
  }
}
if (kind === 'rappeler') {
  await bringRemindersForward();
  process.exit(0);
}

// « choix » répond au numéro qui a envoyé le dernier message (utile avec deux numéros).
const isClick = kind === 'choix' || kind in SHORTCUTS;
const lastNumber = isClick && !values['phone-number-id'] ? readLastNumber(values.from) : null;
let phoneNumberId = lastNumber ?? (await resolvePhoneNumberId());

async function withDb<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) stop('DATABASE_URL manquante.');
  const { db, close } = createDb(url);
  try {
    return await fn(db);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    await close();
    process.exit(1);
  } finally {
    await close();
  }
}

if (DB_COMMANDS.includes(kind)) {
  const now = new Date();
  const text = await withDb((db) => {
    switch (kind) {
      case 'retard':
        return simulateDelay(db, { phoneNumberId, arg: arg ?? '', now });
      case 'alertes':
        return simulateAlertsNow(db, { now });
      case 'verif':
        return simulateCheckin(db, { phoneNumberId, now });
      case 'delai':
        return simulateLateTimeout(db, { now });
      case 'imprevu':
        return simulateImprevu(db, { phoneNumberId, args: positionals.slice(1), now });
      case 'bilan':
        return simulateSummary(db, { phoneNumberId, now });
      case 'collegue':
        if (arg === 'retirer') return removeSimulatedColleague(db, { phoneNumberId, now });
        return simulateColleague(db, { phoneNumberId, ownNumber: arg === 'numero', now });
      case 'complet':
        return simulateFullDay(db, { phoneNumberId, now });
      default:
        return simulatePublicPage(db, { waId: values.from, baseUrl: `http://localhost:${process.env.PORT ?? 3000}`, now });
    }
  });
  console.log(text);
  process.exit(0);
}

const from = kind === 'barber' ? await withDb((db) => barberPersonalPhone(db, { phoneNumberId })) : values.from;
let linkText = '';
if (kind === 'lien') {
  const link = readLastLink(from);
  const target = link ? parseWaMeLink(link) : null;
  if (!target) stop('Aucun lien « Écrire à … » reçu par ce client.');
  phoneNumberId = await withDb((db) => numberByDisplay(db, target.digits));
  linkText = target.text;
  console.log(`Lien ouvert : « ${linkText} » envoyé sur ${target.digits}`);
}
const common = { phoneNumberId, from, name: values.nom, wamid: `wamid.SIMU.${randomUUID()}`, timestamp: nowTs() };

let payload;
if (kind === 'statut') {
  const preset = PRICING_PRESETS[values.pricing as keyof typeof PRICING_PRESETS];
  if (!preset) stop(`--pricing inconnu « ${values.pricing} ». Choix : ${Object.keys(PRICING_PRESETS).join(', ')}`);
  const wamid = !arg || arg === 'dernier' ? await lastOutboundWamid() : arg;
  console.log(`Statut « ${values.statut} » pour ${wamid}, pricing : ${JSON.stringify(preset)}`);
  payload = statusWebhook({ phoneNumberId, wamid, status: values.statut, pricing: preset });
} else if (kind === 'texte') {
  payload = textWebhook({ ...common, text: arg ?? 'Salut' });
} else if (kind === 'lien') {
  payload = textWebhook({ ...common, text: linkText });
} else if (kind === 'retard-client') {
  payload = textWebhook({ ...common, text: "Désolé, j'ai du retard" });
} else if (kind === 'choix' || kind === 'barber' || kind in SHORTCUTS) {
  const choice = kind === 'choix' || kind === 'barber' ? (arg ?? '') : SHORTCUTS[kind as keyof typeof SHORTCUTS];
  const options = readLastOptions(from);
  if (options === null) stop('Ce client n’a encore rien reçu en simulation. Commence par : npm run simulate -- texte "Salut"');
  if (options.length === 0) stop('Le dernier message reçu n’a ni bouton ni liste : rien à cliquer.');
  const option = pickOption(options, choice);
  if (!option) {
    stop(`Choix « ${choice} » introuvable. Options du dernier message :\n${options.map((o, i) => `  ${i + 1}. ${o.title}`).join('\n')}`);
  }
  console.log(`Clic sur « ${option.title} »`);
  payload = clickWebhook(option, common);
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
