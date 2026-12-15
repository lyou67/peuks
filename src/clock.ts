/**
 * Horloge injectée partout où le code a besoin de « maintenant » (file de tâches, fenêtre de
 * 24 h, plafonds…). Les tests passent une horloge fixe ou qu'ils font avancer à la main :
 * aucun `Date.now()` caché.
 */
export type Clock = () => Date;

export const systemClock: Clock = () => new Date();

/** Horloge de test : fixe, qu'on fait avancer avec `advance(ms)` ou `set(date)`. */
export function manualClock(start: Date | string): Clock & { advance(ms: number): void; set(d: Date | string): void } {
  let t = new Date(start).getTime();
  const clock = (() => new Date(t)) as Clock & { advance(ms: number): void; set(d: Date | string): void };
  clock.advance = (ms) => {
    t += ms;
  };
  clock.set = (d) => {
    t = new Date(d).getTime();
  };
  return clock;
}
