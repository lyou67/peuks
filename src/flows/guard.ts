/**
 * Le serveur répond-il assez vite au formulaire ? Meta coupe à 10 s, et le client attend devant un
 * écran figé. Trop lent (ou en erreur) plusieurs fois de suite : les nouveaux clients reçoivent les
 * boutons pendant un moment. Une réponse normale remet le compteur à zéro.
 */
import type { Clock } from '../clock.js';
import type { Mesure } from './endpoint.js';

export const SLOW_MS = 3_000;
export const SLOW_IN_A_ROW = 3;
export const SLOW_PAUSE_MS = 15 * 60_000;

export interface FormGuard {
  record(m: Mesure): void;
  /** Vrai : pas de formulaire en ce moment. */
  isSlow(): boolean;
}

export function createFormGuard(clock: Clock): FormGuard {
  let inARow = 0;
  let pausedUntil = 0;
  return {
    record({ ms, http }) {
      if (http < 500 && ms < SLOW_MS) inARow = 0;
      else if (++inARow >= SLOW_IN_A_ROW) pausedUntil = clock().getTime() + SLOW_PAUSE_MS;
    },
    isSlow: () => clock().getTime() < pausedUntil,
  };
}
