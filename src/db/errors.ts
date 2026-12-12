/**
 * Code d'erreur Postgres (ex. 23P01), quelle que soit la façon dont le pilote ou Drizzle
 * emballe l'erreur (Drizzle la met dans `cause`).
 */
export function pgErrorCode(err: unknown): string | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** 23P01 = violation d'une contrainte d'exclusion : ici, deux RDV qui se chevauchent. */
export const isOverlapError = (err: unknown) => pgErrorCode(err) === '23P01';
