import { describe, expect, it } from 'vitest';
import { fetchPhoneNumberInfo, PhoneNumberInfoError } from '../src/whatsapp/phone-number-info.js';

function fakeFetch(status: number, body: unknown, calls: { url: string; init?: RequestInit }[] = []): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), ...(init ? { init } : {}) });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
}

describe('vérification du token (npm run meta:check)', () => {
  it('lit le numéro en GET, avec le token dans l’en-tête et jamais dans l’URL', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const info = await fetchPhoneNumberInfo({
      version: 'v27.0',
      accessToken: 'TOKEN_SECRET',
      phoneNumberId: '123456',
      fetchFn: fakeFetch(
        200,
        { id: '123456', display_phone_number: '+1 555 000 0000', verified_name: 'Test Number', status: 'CONNECTED', quality_rating: 'GREEN' },
        calls,
      ),
    });
    expect(info).toEqual({
      id: '123456',
      displayPhoneNumber: '+1 555 000 0000',
      verifiedName: 'Test Number',
      status: 'CONNECTED',
      qualityRating: 'GREEN',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toMatch(/^https:\/\/graph\.facebook\.com\/v27\.0\/123456\?fields=/);
    expect(calls[0]!.url).not.toContain('TOKEN_SECRET');
    expect(calls[0]!.init?.method).toBe('GET');
    expect(calls[0]!.init?.headers).toEqual({ Authorization: 'Bearer TOKEN_SECRET' });
  });

  it('remonte le message et le code d’erreur de Meta (token invalide)', async () => {
    const promise = fetchPhoneNumberInfo({
      version: 'v27.0',
      accessToken: 'mauvais',
      phoneNumberId: '123456',
      fetchFn: fakeFetch(401, { error: { message: 'Invalid OAuth access token.', code: 190 } }),
    });
    await expect(promise).rejects.toBeInstanceOf(PhoneNumberInfoError);
    await expect(promise).rejects.toMatchObject({ httpStatus: 401, code: '190', message: 'Invalid OAuth access token.' });
  });
});
