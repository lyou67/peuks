/**
 * Chiffrement des échanges entre un formulaire WhatsApp (Flow) et notre serveur.
 * Doc Meta « Implement endpoints for Flows », vérifiée le 24/12/2026 :
 * - la clé AES (128 bits) de la requête est chiffrée avec notre clé publique (RSA-OAEP, SHA-256) ;
 * - les données sont chiffrées en AES-128-GCM, la marque de 16 octets est collée à la fin ;
 * - la réponse utilise la même clé AES et le même vecteur, dont tous les bits sont inversés.
 */
import {
  constants,
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  privateDecrypt,
  type KeyObject,
  publicEncrypt,
  randomBytes,
} from 'node:crypto';

const TAG_LENGTH = 16;

/** Requête illisible : il faut répondre 421, le téléphone recharge alors la clé publique et réessaie. */
export class FlowDecryptError extends Error {
  constructor() {
    super('Requête du formulaire illisible (mauvaise clé ?)');
    this.name = 'FlowDecryptError';
  }
}

export interface DecryptedFlowRequest {
  body: Record<string, unknown>;
  /** Chiffre la réponse à CETTE requête (texte base64 à renvoyer tel quel). */
  encrypt(response: unknown): string;
}

export function decryptFlowRequest(raw: unknown, privateKey: KeyObject): DecryptedFlowRequest {
  try {
    const r = raw as { encrypted_aes_key: string; encrypted_flow_data: string; initial_vector: string };
    const aesKey = privateDecrypt(
      { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      Buffer.from(r.encrypted_aes_key, 'base64'),
    );
    const iv = Buffer.from(r.initial_vector, 'base64');
    const data = Buffer.from(r.encrypted_flow_data, 'base64');
    const decipher = createDecipheriv('aes-128-gcm', aesKey, iv, { authTagLength: TAG_LENGTH });
    decipher.setAuthTag(data.subarray(-TAG_LENGTH));
    const clear = Buffer.concat([decipher.update(data.subarray(0, -TAG_LENGTH)), decipher.final()]);
    const body = JSON.parse(clear.toString('utf8')) as Record<string, unknown>;
    return {
      body,
      encrypt(response) {
        const flipped = Buffer.from(iv.map((b) => b ^ 0xff));
        const cipher = createCipheriv('aes-128-gcm', aesKey, flipped, { authTagLength: TAG_LENGTH });
        return Buffer.concat([cipher.update(JSON.stringify(response), 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64');
      },
    };
  } catch {
    throw new FlowDecryptError();
  }
}

/** Clé privée sur une seule ligne (base64 du PKCS#8), pour .env et Railway. */
export function generateFlowKey(): string {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
}

export const readFlowKey = (value: string): KeyObject =>
  createPrivateKey({ key: Buffer.from(value, 'base64'), type: 'pkcs8', format: 'der' });

export const publicPem = (privateKey: KeyObject): string =>
  createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();

/** Joue le téléphone : chiffre une demande et sait lire la réponse (contrôle du serveur, tests). */
export function encryptAsPhone(body: object, pem: string): { payload: Record<string, string>; read(answer: string): any } {
  const aesKey = randomBytes(16);
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-128-gcm', aesKey, iv, { authTagLength: TAG_LENGTH });
  const data = Buffer.concat([cipher.update(JSON.stringify(body), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return {
    payload: {
      encrypted_flow_data: data.toString('base64'),
      encrypted_aes_key: publicEncrypt({ key: pem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, aesKey).toString('base64'),
      initial_vector: iv.toString('base64'),
    },
    read(answer) {
      const all = Buffer.from(answer, 'base64');
      const decipher = createDecipheriv('aes-128-gcm', aesKey, Buffer.from(iv.map((b) => b ^ 0xff)), { authTagLength: TAG_LENGTH });
      decipher.setAuthTag(all.subarray(-TAG_LENGTH));
      return JSON.parse(Buffer.concat([decipher.update(all.subarray(0, -TAG_LENGTH)), decipher.final()]).toString('utf8'));
    },
  };
}
