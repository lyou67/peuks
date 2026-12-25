/** Installation d'un salon par fichier : relançable, ne modifie rien sans qu'on le demande. */
import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/client.js';
import { accessLinks, barbers, salons, services, whatsappNumbers, workingHours } from '../src/db/schema.js';
import { parseInstallConfig, type InstallConfig } from '../src/setup/config.js';
import { installSalon, type InstallOptions } from '../src/setup/install.js';
import { createTestDb } from './helpers.js';

const example = () => JSON.parse(readFileSync('salons/exemple.json', 'utf8')) as any;
const config = (raw: unknown = example()): InstallConfig => {
  const p = parseInstallConfig(raw);
  if (!p.ok) throw new Error(p.errors.join('\n'));
  return p.config;
};
const errors = (change: (raw: any) => void) => {
  const raw = example();
  change(raw);
  const p = parseInstallConfig(raw);
  return p.ok ? [] : p.errors;
};

let db: Db;
beforeEach(async () => {
  ({ db } = await createTestDb());
});
const install = (c = config(), opts: Partial<InstallOptions> = {}) =>
  installSalon(db, c, { apply: true, replaceHours: false, replacePrices: false, now: new Date('2026-12-14T08:00:00Z'), ...opts });
const count = async () => ({
  salons: (await db.select().from(salons)).length,
  barbers: (await db.select().from(barbers)).length,
  services: (await db.select().from(services)).length,
  hours: (await db.select().from(workingHours)).length,
  numbers: (await db.select().from(whatsappNumbers)).length,
  links: (await db.select().from(accessLinks)).length,
});

describe('fichier', () => {
  it('l’exemple est valide', () => {
    expect(config().barbers).toHaveLength(2);
  });

  it('erreurs signalées avant toute écriture', () => {
    expect(errors((r) => (r.barbers[0].horraires = {}))[0]).toContain('clé inconnue « horraires »');
    expect(errors((r) => (r.barbers[0].prestations = []))[0]).toContain('au moins une');
    expect(errors((r) => (r.barbers[0].horaires = {}))[0]).toContain('au moins un jour ouvert');
    expect(errors((r) => (r.barbers[1].prenom = 'nadir')).join()).toContain('deux barbers');
    expect(errors((r) => (r.gerant.barber = 'Younes')).join()).toContain('loueur');
    expect(errors((r) => (r.barbers[0].paiement = ['CB'])).join()).toContain('réservés à un loueur');
    expect(errors((r) => (r.salon.paiement = ['CB', 'Apple Pay'])).join()).toContain('salon.paiement');
    expect(errors((r) => (r.salon.paiement = 'CB')).join()).toContain('salon.paiement');
    expect(errors((r) => (r.salon.ageEnfant = 6)).join()).toContain('clé inconnue « ageEnfant »');
    expect(
      errors((r) => {
        r.barbers = [r.barbers[1]];
        delete r.gerant;
        r.numeroSalon = { phoneNumberId: '1', affiche: '+33', type: 'test' };
      }).join(),
    ).toContain('ne pourrait proposer personne');
  });
});

describe('installation', () => {
  it('à blanc : tout est annoncé, rien n’est écrit', async () => {
    const r = await install(config(), { apply: false });
    expect(r.added.length).toBeGreaterThan(5);
    expect(r.links.map((l) => l.token)).toEqual([null, null]);
    expect(await count()).toEqual({ salons: 0, barbers: 0, services: 0, hours: 0, numbers: 0, links: 0 });
  });

  it('première fois : tout est créé, un lien par personne ; relancée : aucun doublon, aucun lien', async () => {
    const first = await install();
    expect(first.links.map((l) => l.who)).toEqual(['Nadir (gérant)', 'Younes (loueur)']);
    expect(first.links.every((l) => l.token)).toBe(true);
    expect(first.warnings).toEqual([]);
    const after = await count();
    expect(after).toMatchObject({ salons: 1, barbers: 2, services: 4, numbers: 2, links: 2 });
    const [salon] = await db.select().from(salons);
    expect(salon).toMatchObject({ mode: 'mixte', managerFirstName: 'Nadir', managerPhone: '33600000001' });
    expect(salon!.managerBarberId).not.toBeNull();

    const again = await install();
    expect(again).toMatchObject({ added: [], replaced: [], differences: [], links: [] });
    expect(again.alreadyLinked).toHaveLength(2);
    expect(await count()).toEqual(after);
  });

  it('relancée sur une base modifiée dans l’app : rien n’est touché, les différences sont listées', async () => {
    await install();
    await db.update(services).set({ priceCents: 2300 }).where(eq(services.name, 'Coupe + barbe'));
    await db.update(salons).set({ address: 'Nouvelle adresse' });
    await db.update(workingHours).set({ endTime: '18:00' }).where(eq(workingHours.weekday, 6));
    const r = await install();
    expect(r.added).toEqual([]);
    const text = r.differences.join('\n');
    expect(text).toContain('Coupe + barbe, prix : en base « 23 € », dans le fichier « 25 € »');
    expect(text).toContain('salon, address');
    expect(text).toContain('Nadir, horaires');
    const [s] = await db.select().from(services).where(eq(services.name, 'Coupe + barbe'));
    expect(s!.priceCents).toBe(2300);
  });

  it('ajoute seulement ce qui manque', async () => {
    const raw = example();
    raw.barbers[0].prestations = raw.barbers[0].prestations.slice(0, 1);
    await install(config(raw));
    const r = await install();
    expect(r.added).toEqual(['Nadir : Coupe + barbe (45 min, 25 €)', 'Nadir : Barbe (20 min, 10 €)']);
  });

  it('--remplacer prix ne touche que les prix ; --remplacer horaires que les horaires', async () => {
    await install();
    await db.update(services).set({ priceCents: 2300, durationMinutes: 60 }).where(eq(services.name, 'Coupe + barbe'));
    await db.update(workingHours).set({ endTime: '18:00' }).where(eq(workingHours.weekday, 6));

    const preview = await install(config(), { apply: false, replacePrices: true });
    expect(preview.replaced).toEqual(['Nadir, Coupe + barbe : 23 € → 25 €']);

    const prices = await install(config(), { replacePrices: true });
    expect(prices.replaced).toHaveLength(1);
    const [s] = await db.select().from(services).where(eq(services.name, 'Coupe + barbe'));
    expect(s).toMatchObject({ priceCents: 2500, durationMinutes: 60 });
    expect((await db.select().from(workingHours).where(eq(workingHours.weekday, 6))).every((h) => h.endTime.startsWith('18:00'))).toBe(true);

    const hours = await install(config(), { replaceHours: true });
    expect(hours.replaced).toHaveLength(2);
    expect((await db.select().from(workingHours).where(eq(workingHours.weekday, 6))).every((h) => h.endTime.startsWith('19:00'))).toBe(true);
  });

  it('un barber parti n’est pas ramené, un autre numéro n’est pas ajouté', async () => {
    await install();
    await db.update(barbers).set({ active: false }).where(eq(barbers.firstName, 'Younes'));
    const raw = example();
    raw.barbers[0].numero.phoneNumberId = '999';
    const r = await install(config(raw));
    expect(r.differences.join('\n')).toContain('Younes : parti du salon');
    expect(r.differences.join('\n')).toContain('numéro de Nadir : un autre numéro est déjà branché');
    expect(r.added).toEqual([]);
  });
});
