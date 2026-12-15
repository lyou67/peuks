/**
 * Appel HTTP direct à la WhatsApp Cloud API (pas de SDK tiers).
 * POST https://graph.facebook.com/{GRAPH_API_VERSION}/{phone_number_id}/messages
 */

/**
 * Réponse d'un envoi : le wamid attribué par Meta. En simulation, un faux wamid « wamid.SIMU… »
 * (rien n'est parti chez Meta) : il permet de simuler ensuite un webhook de statut.
 */
export interface GraphSendResult {
  wamid: string;
  simulated: boolean;
}

export interface GraphApi {
  /** Envoie le message et renvoie le wamid attribué par Meta. Lève GraphApiError sinon. */
  sendMessage(phoneNumberId: string, payload: Record<string, unknown>): Promise<GraphSendResult>;
}

export class GraphApiError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly code: string | null,
  ) {
    super(message);
    this.name = 'GraphApiError';
  }
}

export function createGraphApi(opts: {
  version: string;
  accessToken: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): GraphApi {
  const fetchFn = opts.fetchFn ?? fetch;
  return {
    async sendMessage(phoneNumberId, payload) {
      const url = `https://graph.facebook.com/${opts.version}/${encodeURIComponent(phoneNumberId)}/messages`;
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${opts.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
      });
      const data = (await res.json().catch(() => null)) as {
        messages?: { id?: string }[];
        error?: { message?: string; code?: number };
      } | null;

      const wamid = data?.messages?.[0]?.id;
      if (res.ok && wamid) return { wamid, simulated: false };

      // Le message d'erreur de Meta ne contient pas le texte envoyé : on peut le logguer.
      const code = data?.error?.code !== undefined ? String(data.error.code) : null;
      throw new GraphApiError(data?.error?.message ?? `Réponse inattendue de Meta (HTTP ${res.status})`, res.status, code);
    },
  };
}
