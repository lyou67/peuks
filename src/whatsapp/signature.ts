import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Vérifie l'en-tête X-Hub-Signature-256 envoyé par Meta.
 * Meta calcule un HMAC-SHA256 du corps BRUT de la requête avec l'App Secret, et l'envoie sous
 * la forme « sha256=<hex> ». Il faut le recalculer sur les octets exacts reçus (pas sur un
 * JSON re-sérialisé, qui peut différer : espaces, accents échappés…).
 */
export function isValidSignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header || !appSecret) return false;
  const prefix = 'sha256=';
  if (!header.startsWith(prefix)) return false;
  const received = header.slice(prefix.length);
  if (!/^[0-9a-f]{64}$/i.test(received)) return false;

  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  const receivedBuf = Buffer.from(received, 'hex');
  // Comparaison à temps constant pour ne rien laisser deviner par le temps de réponse.
  return receivedBuf.length === expected.length && timingSafeEqual(receivedBuf, expected);
}

/** Calcule la signature attendue (utile pour les tests et les essais en local). */
export function signBody(rawBody: Buffer | string, appSecret: string): string {
  return 'sha256=' + createHmac('sha256', appSecret).update(rawBody).digest('hex');
}
