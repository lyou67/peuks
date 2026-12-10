import { describe, expect, it } from 'vitest';
import { isValidSignature, signBody } from '../src/whatsapp/signature.js';

const SECRET = 'secret-de-test';
const body = Buffer.from('{"object":"whatsapp_business_account","entry":[{"msg":"Ça va ? é"}]}');

describe('signature X-Hub-Signature-256', () => {
  it('accepte une signature valide calculée sur le corps brut', () => {
    expect(isValidSignature(body, signBody(body, SECRET), SECRET)).toBe(true);
  });

  it('refuse une signature faite avec un autre secret', () => {
    expect(isValidSignature(body, signBody(body, 'autre-secret'), SECRET)).toBe(false);
  });

  it('refuse si le corps a été modifié (même d’un seul caractère)', () => {
    const modifie = Buffer.from(body.toString().replace('Ça', 'Ca'));
    expect(isValidSignature(modifie, signBody(body, SECRET), SECRET)).toBe(false);
  });

  it('refuse si le JSON a été re-sérialisé (espaces différents)', () => {
    const reserialise = Buffer.from(JSON.stringify(JSON.parse(body.toString()), null, 1));
    expect(isValidSignature(reserialise, signBody(body, SECRET), SECRET)).toBe(false);
  });

  it('refuse un en-tête absent, vide, sans préfixe ou mal formé', () => {
    const hex = signBody(body, SECRET).slice('sha256='.length);
    expect(isValidSignature(body, undefined, SECRET)).toBe(false);
    expect(isValidSignature(body, '', SECRET)).toBe(false);
    expect(isValidSignature(body, hex, SECRET)).toBe(false);
    expect(isValidSignature(body, 'sha1=' + hex, SECRET)).toBe(false);
    expect(isValidSignature(body, 'sha256=zz', SECRET)).toBe(false);
  });

  it('refuse tout si le secret n’est pas configuré', () => {
    expect(isValidSignature(body, signBody(body, ''), '')).toBe(false);
  });
});
