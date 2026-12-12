/**
 * Lecture seule : demande à Meta les informations d'un numéro WhatsApp.
 * GET https://graph.facebook.com/{GRAPH_API_VERSION}/{phone_number_id}?fields=…
 *
 * Sert à vérifier qu'un token marche (npm run meta:check) sans envoyer de message.
 */

export interface PhoneNumberInfo {
  id: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  /** Ex. « CONNECTED » : le numéro doit être connecté pour envoyer et recevoir. */
  status: string | null;
  qualityRating: string | null;
}

export class PhoneNumberInfoError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly code: string | null,
  ) {
    super(message);
    this.name = 'PhoneNumberInfoError';
  }
}

const FIELDS = 'display_phone_number,verified_name,status,quality_rating';

export async function fetchPhoneNumberInfo(opts: {
  version: string;
  accessToken: string;
  phoneNumberId: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<PhoneNumberInfo> {
  const fetchFn = opts.fetchFn ?? fetch;
  const url = `https://graph.facebook.com/${opts.version}/${encodeURIComponent(opts.phoneNumberId)}?fields=${FIELDS}`;
  const res = await fetchFn(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${opts.accessToken}` },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
  });
  const data = (await res.json().catch(() => null)) as {
    id?: string;
    display_phone_number?: string;
    verified_name?: string;
    status?: string;
    quality_rating?: string;
    error?: { message?: string; code?: number };
  } | null;

  if (res.ok && data?.id) {
    return {
      id: data.id,
      displayPhoneNumber: data.display_phone_number ?? null,
      verifiedName: data.verified_name ?? null,
      status: data.status ?? null,
      qualityRating: data.quality_rating ?? null,
    };
  }
  const code = data?.error?.code !== undefined ? String(data.error.code) : null;
  throw new PhoneNumberInfoError(data?.error?.message ?? `Réponse inattendue de Meta (HTTP ${res.status})`, res.status, code);
}
