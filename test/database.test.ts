import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/client.js';
import { whatsappNumbers } from '../src/db/schema.js';
import { createTestDb, seedBarber } from './helpers.js';

let db: Db;
beforeAll(async () => {
  ({ db } = await createTestDb());
});

describe('sécurité et intégrité de la base', () => {
  it('le RLS est activé sur TOUTES les tables du schéma public (API REST Supabase fermée)', async () => {
    const res = await db.execute<{ relname: string; relrowsecurity: boolean }>(sql`
      select c.relname, c.relrowsecurity
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'`);
    const rows = (res as unknown as { rows: { relname: string; relrowsecurity: boolean }[] }).rows;
    expect(rows.length).toBe(21);
    const sansRls = rows.filter((r) => !r.relrowsecurity).map((r) => r.relname);
    expect(sansRls).toEqual([]);
  });

  it('un numéro WhatsApp appartient soit à un barber, soit à un salon, jamais aux deux ni à personne', async () => {
    const { salon, barber } = await seedBarber(db, { phoneNumberId: 'num-1' });
    const base = { displayPhoneNumber: '+33 1', kind: 'test' as const };
    await expect(db.insert(whatsappNumbers).values({ ...base, phoneNumberId: 'num-2' })).rejects.toThrow();
    await expect(
      db.insert(whatsappNumbers).values({ ...base, phoneNumberId: 'num-3', barberId: barber.id, salonId: salon.id }),
    ).rejects.toThrow();
    await expect(db.insert(whatsappNumbers).values({ ...base, phoneNumberId: 'num-4', salonId: salon.id })).resolves.toBeDefined();
  });
});
