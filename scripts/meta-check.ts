/**
 * Vérifie le token Meta du fichier .env SANS envoyer de message et sans toucher à la base :
 * demande à Meta le nom et le statut du numéro WhatsApp.
 *
 *   npm run meta:check -- --phone-number-id 123456789012345
 *
 * Le phone_number_id se trouve dans l'app Meta : WhatsApp > Configuration de l'API (« ID du numéro de téléphone »).
 * Le token n'est jamais affiché.
 */
import { parseArgs } from 'node:util';
import { loadDotEnv } from '../src/config.js';
import { fetchPhoneNumberInfo, PhoneNumberInfoError } from '../src/whatsapp/phone-number-info.js';

loadDotEnv();

const { values } = parseArgs({ options: { 'phone-number-id': { type: 'string' } } });

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

const phoneNumberId = values['phone-number-id']?.trim();
if (!phoneNumberId) stop('Usage : npm run meta:check -- --phone-number-id 123456789012345');
const accessToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
if (!accessToken) stop('WHATSAPP_ACCESS_TOKEN est vide dans .env.');
const version = process.env.GRAPH_API_VERSION?.trim();
if (!version) stop('GRAPH_API_VERSION est vide dans .env.');

try {
  const info = await fetchPhoneNumberInfo({ version, accessToken, phoneNumberId });
  console.log('Token OK : Meta répond pour ce numéro.');
  console.log(`  Numéro       : ${info.displayPhoneNumber ?? '?'}`);
  console.log(`  Nom affiché  : ${info.verifiedName ?? '?'}`);
  console.log(`  Statut       : ${info.status ?? '?'}`);
  console.log(`  Qualité      : ${info.qualityRating ?? '?'}`);
} catch (err) {
  if (err instanceof PhoneNumberInfoError) {
    const code = err.code ? `, code ${err.code}` : '';
    stop(`Meta refuse (HTTP ${err.httpStatus}${code}) : ${err.message}`);
  }
  stop(`Impossible de joindre Meta : ${err instanceof Error ? err.message : String(err)}`);
}
