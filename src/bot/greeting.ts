/**
 * Salutation miroir : le bot reprend la salutation du client (« Wesh », « Salam »…). Détection sur
 * le DÉBUT du message seulement, sans tenir compte de la casse, des accents ni des lettres
 * répétées. Aucun autre mot du message n'est jamais repris : la réponse vient de la table.
 */
import { SALUTATIONS } from '../messages/fr.js';

/** « Salaaam » → « salam ». « cc » reste « cc » (sinon « c bon samedi ? » serait un « cc »). */
function normalizeWord(word: string): string {
  return /^c{2,}$/.test(word) ? 'cc' : word.replace(/(.)\1+/g, '$1');
}

function words(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map(normalizeWord);
}

/** Les variantes les plus longues d'abord : « salam aleykoum » avant « salam ». */
const TABLE = SALUTATIONS.flatMap(([variants, reply]) => variants.map((v) => ({ words: words(v), reply }))).sort(
  (a, b) => b.words.length - a.words.length,
);

/** La réponse à la salutation qui ouvre ce message, ou null. */
export function detectGreeting(text: string): string | null {
  const start = words(text).slice(0, 3);
  return TABLE.find((entry) => entry.words.every((w, i) => start[i] === w))?.reply ?? null;
}
