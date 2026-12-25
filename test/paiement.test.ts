import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { checkRenterProfile } from '../src/agenda/settings.js';
import type { Db } from '../src/db/client.js';
import { salons } from '../src/db/schema.js';
import { createTestDb } from './helpers.js';

const saved = (form: Record<string, string>) => {
  const c = checkRenterProfile(form);
  return c.ok ? c.value.paymentMethods : c.error;
};

describe('moyens de paiement : CB et Espèces, rien d’autre', () => {
  let db: Db;
  let salonId: string;
  beforeEach(async () => {
    ({ db } = await createTestDb());
    salonId = (await db.insert(salons).values({ name: 'Salon' }).returning())[0]!.id;
  });
  const write = (paymentMethods: string | null) => db.update(salons).set({ paymentMethods }).where(eq(salons.id, salonId));
  const read = async () => (await db.select().from(salons).where(eq(salons.id, salonId)))[0]!.paymentMethods;

  it('les cases cochées : l’une, l’autre, les deux ou aucune', () => {
    expect(saved({ cb: 'on' })).toBe('CB');
    expect(saved({ especes: 'on' })).toBe('Espèces');
    expect(saved({ especes: 'on', cb: 'on' })).toBe('CB, Espèces');
    expect(saved({})).toBeNull();
    // Un texte libre envoyé à la main n'est pas pris.
    expect(saved({ paiement: 'Apple Pay' })).toBeNull();
  });

  it('la base refuse tout autre texte', async () => {
    for (const ok of ['CB', 'Espèces', 'CB, Espèces', null]) await write(ok);
    for (const refused of ['Apple Pay', 'CB, espèces', 'Espèces, CB', '']) await expect(write(refused)).rejects.toThrow();
  });

  it('migration 0016 : ce qui existait est converti, le reste retiré', async () => {
    const migration = readFileSync('drizzle/0016_paiement_cb_especes.sql', 'utf8');
    const convert = migration.split('--> statement-breakpoint').find((s) => s.includes('UPDATE "salons"'))!;
    await db.execute(sql`ALTER TABLE salons DROP CONSTRAINT salons_payment_methods_ck`);
    for (const [before, after] of [
      ['CB, espèces, Apple Pay', 'CB, Espèces'],
      ['Espèces, carte', 'CB, Espèces'],
      ['liquide seulement', 'Espèces'],
      ['CB uniquement', 'CB'],
      ['Lydia, PayPal, chèque', null],
      [null, null],
    ] as const) {
      await write(before);
      await db.execute(sql.raw(convert));
      expect(await read(), String(before)).toBe(after);
    }
  });
});
