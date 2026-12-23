/**
 * Un salon bien configuré ne répond JAMAIS « Les RDV en ligne ne sont pas encore ouverts ici » :
 * ni sur le numéro du salon, ni sur celui d'un barber, ni au milieu d'un parcours.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveService } from '../src/agenda/settings.js';
import { removeFromTeam, setManagerCuts } from '../src/agenda/staff.js';
import { installDemoAgenda } from '../src/db/demo-agenda.js';
import { barbers, services, whatsappNumbers } from '../src/db/schema.js';
import { createHarness, type Harness } from './harness.js';

const SALON_NUMBER = '333333333';
const SAMI = '33700000001';
const MESSAGE = 'pas encore ouverts';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterEach(async () => {
  // Quoi qu'il se soit passé dans le test, aucun message envoyé ne doit contenir la phrase.
  expect(JSON.stringify(h.meta.sent)).not.toContain(MESSAGE);
  await h.close();
});

async function addBarber(firstName: string, opts: { services?: boolean } = {}) {
  const [b] = await h.db.insert(barbers).values({ salonId: h.karim.salon.id, firstName, status: 'salarie' }).returning();
  if (opts.services !== false) {
    await installDemoAgenda(h.db, { barberId: b!.id, salonId: h.karim.salon.id, today: '2026-12-14', address: '12 rue Oberkampf' });
  }
  return b!;
}

const salonNumber = () =>
  h.db.insert(whatsappNumbers).values({ phoneNumberId: SALON_NUMBER, displayPhoneNumber: '+33 7 00 00 00 00', salonId: h.karim.salon.id, kind: 'test' });

const onSalon = () => h.client(SAMI, 'Sami', SALON_NUMBER);
const onKarim = () => h.client(SAMI, 'Sami');
const cutAll = (barberId: string) => h.db.update(services).set({ active: false }).where(eq(services.barberId, barberId));

describe('numéro d’un salon bien configuré', () => {
  it('deux barbers : « Avec qui ? », chacun d’eux et « Peu importe » mènent aux prestations', async () => {
    await addBarber('Yanis');
    await salonNumber();
    for (const [i, choice] of ['Karim', 'Yanis', 'Peu importe'].entries()) {
      const c = h.client(`3370000001${i}`, 'Sami', SALON_NUMBER);
      await c.texte('Salut');
      await c.choix(choice);
      expect(c.titles()).toContain('Coupe');
    }
  });

  it('un seul barber : ses prestations tout de suite', async () => {
    await salonNumber();
    const c = onSalon();
    await c.texte('Salut');
    expect(c.titles()).toContain('Coupe');
  });

  it('gérant qui coupe mais sans prestation : il n’est pas proposé, rien ne se ferme', async () => {
    await setManagerCuts(h.db, { salonId: h.karim.salon.id, cuts: true, firstName: 'Nadir', now: h.now });
    await salonNumber();
    const c = onSalon();
    await c.texte('Salut');
    expect(c.titles()).toContain('Coupe');
    expect(c.titles()).not.toContain('Nadir');
  });

  it('un barber perd ses prestations au milieu d’un parcours : vieux boutons et texte libre continuent', async () => {
    const yanis = await addBarber('Yanis');
    await salonNumber();
    const c = onSalon();
    await c.texte('Salut');
    const who = c.last();
    await c.choix('Yanis');
    await c.choix('Coupe');
    const days = c.last();
    await cutAll(yanis.id);
    await c.choix('Mardi 15 déc.', days);
    await c.texte('t’es là ?');
    await c.choix('Yanis', who);
    expect(c.titles()).toContain('Coupe');
  });

  it('le numéro d’un barber parti redevient un numéro du salon : les autres sont proposés', async () => {
    await addBarber('Yanis');
    const left = await removeFromTeam(h.db, { barberId: h.karim.barber.id, now: h.now });
    expect(left.ok).toBe(true);
    const c = onKarim();
    await c.texte('Salut');
    expect(c.titles()).toContain('Coupe');
  });
});

describe('numéro d’un barber', () => {
  it('1er message, puis infos du salon : toujours ses prestations', async () => {
    const c = onKarim();
    await c.texte('Salut');
    expect(c.titles()).toContain('Coupe');
    await c.choix('ℹ️ Infos du salon');
    expect(c.titles()).toContain('Coupe');
  });

  it('couper sa dernière prestation active est refusé ; les autres se coupent', async () => {
    const list = await h.db.select().from(services).where(and(eq(services.barberId, h.karim.barber.id), eq(services.active, true)));
    const off = (s: (typeof list)[number]) =>
      saveService(h.db, h.karim.barber.id, { serviceId: s.id, name: s.name, durationMinutes: s.durationMinutes, priceCents: s.priceCents, active: false });
    const [last, ...others] = list;
    for (const s of others) expect(await off(s)).toBe('ok');
    expect(await off(last!)).toBe('derniere');
    const c = onKarim();
    await c.texte('Salut');
    expect(c.titles()).toContain(last!.name);
  });
});
