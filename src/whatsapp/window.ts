/**
 * Règles pures (sans base) de l'envoi intelligent : fenêtre de 24 h, choix libre / modèle,
 * plafonds. Testées à part (test/smart-send.test.ts).
 */

/** Fenêtre de service client de Meta : 24 h après le dernier message reçu du contact. */
export const WINDOW_MS = 24 * 60 * 60_000;
/**
 * Marge de sécurité : un message libre parti à 23h59 pourrait arriver chez Meta après la
 * fermeture et être refusé. Dans les 10 dernières minutes, on considère la fenêtre fermée.
 */
export const WINDOW_SAFETY_MS = 10 * 60_000;

/** La fenêtre de 24 h est-elle ouverte ? (dernier message reçu de CE contact sur CE numéro) */
export function isWindowOpen(lastInboundAt: Date | null, now: Date): boolean {
  if (!lastInboundAt) return false;
  return now.getTime() - lastInboundAt.getTime() < WINDOW_MS - WINDOW_SAFETY_MS;
}

export type SendMode = 'libre' | 'modele';

/**
 * Fenêtre ouverte → message libre (jamais un modèle quand un message libre suffit).
 * Fenêtre fermée → modèle, s'il y en a un. Sinon : rien ne peut partir.
 */
export function chooseMode(opts: { windowOpen: boolean; hasFree: boolean; hasTemplate: boolean }): SendMode | null {
  if (opts.windowOpen && opts.hasFree) return 'libre';
  if (opts.hasTemplate) return 'modele';
  return null;
}

export type Purpose =
  | 'conversation'
  | 'rappel'
  | 'confirmation_matin'
  | 'alerte_retard'
  | 'place_liberee'
  | 'imprevu'
  | 'barber';

/**
 * Raisons comptées dans MAX_PAID_TEMPLATES_PER_BOOKING (1 rappel + 2 alertes de retard).
 * Jamais : l'imprévu, les réponses à un client, les messages au barber. Les places libérées sont
 * comptées à part (par créneau libéré).
 */
export const CAPPED_PURPOSES: readonly Purpose[] = ['rappel', 'confirmation_matin', 'alerte_retard'];

export interface CapLimits {
  maxPaidTemplatesPerBooking: number;
  maxOffersPerFreedSlot: number;
}

export type CapReason = 'plafond_modeles' | 'plafond_offres';

/**
 * Le plafond bloque-t-il cet envoi ?
 * - place libérée : 3 offres au plus par créneau libéré (libres ou modèles) ;
 * - rappel / alerte : plafond de modèles PAYANTS par RDV. Un message libre (fenêtre ouverte)
 *   n'est jamais bloqué : « plafond atteint, message libre possible si la fenêtre est ouverte ».
 */
export function capReason(
  opts: { purpose: Purpose; mode: SendMode; paidTemplatesForBooking: number; offersForSlot: number },
  limits: CapLimits,
): CapReason | null {
  if (opts.purpose === 'place_liberee' && opts.offersForSlot >= limits.maxOffersPerFreedSlot) return 'plafond_offres';
  if (opts.mode === 'modele' && CAPPED_PURPOSES.includes(opts.purpose) && opts.paidTemplatesForBooking >= limits.maxPaidTemplatesPerBooking) {
    return 'plafond_modeles';
  }
  return null;
}
