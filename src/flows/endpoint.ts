/**
 * L'adresse que WhatsApp appelle à chaque écran du formulaire. Ici : signature, chiffrement,
 * contrôle de santé, erreurs du téléphone, temps de réponse. Le contenu des écrans est ailleurs.
 */
import type { KeyObject } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { isValidSignature } from '../whatsapp/signature.js';
import { decryptFlowRequest, FlowDecryptError } from './crypto.js';

export interface FlowRequest {
  action: string;
  /** Écran d'où vient la demande (vide à l'ouverture). */
  screen: string;
  token: string;
  data: Record<string, unknown>;
}

export interface FlowScreen {
  screen: string;
  data: Record<string, unknown>;
}

export interface Mesure {
  etape: string;
  ms: number;
  http: number;
}

export interface FlowEndpointOptions {
  path: string;
  privateKey: KeyObject;
  appSecret: string;
  /** `null` : jeton inconnu, expiré ou déjà utilisé. */
  answer(request: FlowRequest): Promise<FlowScreen | null> | FlowScreen | null;
  expiredMessage: string;
  onMesure?: ((m: Mesure) => void) | undefined;
  /** Erreur vue par le téléphone (écran mal formé…). */
  onClientError?: ((error: string) => void) | undefined;
}

export const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** À appeler dans un contexte Fastify à part : le corps BRUT est gardé pour la signature. */
export function registerFlowEndpoint(app: FastifyInstance, opts: FlowEndpointOptions): void {
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  app.post(opts.path, async (req, reply) => {
    const started = performance.now();
    let etape = 'illisible';
    const done = (http: number, body: string | object) => {
      opts.onMesure?.({ etape, ms: performance.now() - started, http });
      return reply.code(http).type(typeof body === 'string' ? 'text/plain' : 'application/json').send(body);
    };
    const raw = req.body;
    const signature = req.headers['x-hub-signature-256'];
    if (!Buffer.isBuffer(raw) || !isValidSignature(raw, typeof signature === 'string' ? signature : undefined, opts.appSecret)) {
      etape = 'signature refusée';
      return done(432, '');
    }
    try {
      const { body, encrypt } = decryptFlowRequest(JSON.parse(raw.toString('utf8')), opts.privateKey);
      const data = (body.data ?? {}) as Record<string, unknown>;
      etape = str(data.etape) || str(body.action);
      if (body.action === 'ping') return done(200, encrypt({ data: { status: 'active' } }));
      if (data.error !== undefined) {
        etape = 'erreur du téléphone';
        opts.onClientError?.(`${str(data.error)} ${str(data.error_message)}`.trim());
        return done(200, encrypt({ data: { acknowledged: true } }));
      }
      const screen = await opts.answer({ action: str(body.action), screen: str(body.screen), token: str(body.flow_token), data });
      return screen ? done(200, encrypt(screen)) : done(427, { error_msg: opts.expiredMessage });
    } catch (err) {
      if (err instanceof FlowDecryptError || err instanceof SyntaxError) return done(421, '');
      app.log.error({ etape, err: err instanceof Error ? err.message.slice(0, 200) : 'inconnue' }, 'Formulaire : erreur');
      return done(500, '');
    }
  });
}

/** Ferme le formulaire. */
export const flowDone = (token: string): FlowScreen => ({
  screen: 'SUCCESS',
  data: { extension_message_response: { params: { flow_token: token } } },
});
