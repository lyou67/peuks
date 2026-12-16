/**
 * Les commandes de `npm run simulate` pour l'étape 4C, jouées contre la vraie app (Postgres en
 * mémoire, faux Meta) : chaque cas du cahier des charges se rejoue en quelques commandes.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parisDateTime } from '../src/agenda/time.js';
import { appointments, barbers, clients, services } from '../src/db/schema.js';
import {
  barberPersonalPhone,
  simulateAlertsNow,
  simulateCheckin,
  simulateDelay,
  simulateImprevu,
  simulateLateTimeout,
  simulatePublicPage,
} from '../src/whatsapp/simulate-actions.js';
import { createHarness, type Harness } from './harness.js';

/** Vendredi 18 décembre 2026, 14h05. */
const DAY = '2026-12-18';
const at = (h: number, m = 0) => parisDateTime(DAY, h * 60 + m);
const SAMI = '33700000001';
const PERSO = '33611223344';

let h: Harness;
let phoneNumberId: string;

beforeEach(async () => {
  h = await createHarness();
  phoneNumberId = h.karim.number.phoneNumberId;
  await h.db.update(barbers).set({ personalPhone: PERSO }).where(eq(barbers.id, h.karim.barber.id));
  const [client] = await h.db
    .insert(clients)
    .values({ whatsappNumberId: h.karim.number.id, waId: SAMI, firstName: 'Sami', lastMessageAt: at(13), rgpdNoticeSentAt: at(9) })
    .returning();
  const [service] = await h.db.select().from(services).where(eq(services.barberId, h.karim.barber.id)).limit(1);
  await h.db.insert(appointments).values({ barberId: h.karim.barber.id, clientId: client!.id, serviceId: service!.id, startsAt: at(14, 30), endsAt: at(15), status: 'confirme' });
  h.setNow(at(14, 5));
});
afterEach(async () => {
  await h.close();
});

const sami = () => h.client(SAMI, 'Sami');

describe('npm run simulate, étape 4C', () => {
  it('retard +20, puis alertes', async () => {
    expect(await simulateDelay(h.db, { phoneNumberId, arg: '+20', now: h.now })).toContain('Karim : 20 min de retard');
    await h.run();
    expect(h.meta.sent).toHaveLength(0);
    expect(await simulateAlertsNow(h.db, { now: h.now })).toContain('lancées');
    await h.run();
    expect(sami().body()).toContain('viens plutôt vers 14h50');
  });

  it('retard -10 et heure', async () => {
    await simulateDelay(h.db, { phoneNumberId, arg: '+20', now: h.now });
    expect(await simulateDelay(h.db, { phoneNumberId, arg: '-10', now: h.now })).toContain('10 min de retard');
    expect(await simulateDelay(h.db, { phoneNumberId, arg: 'heure', now: h.now })).toContain("Karim : à l'heure");
  });

  it('page', async () => {
    expect(await simulatePublicPage(h.db, { waId: SAMI, baseUrl: 'http://localhost:3000', now: h.now })).toMatch(/http:\/\/localhost:3000\/r\/[0-9a-f-]{36}/);
  });

  it('verif : part, ou dit pourquoi elle ne part pas', async () => {
    expect(await simulateCheckin(h.db, { phoneNumberId, now: h.now })).toContain('part à Karim');
    await h.run();
    expect(h.client(PERSO).body()).toContain('peuks_verif_retard');
    expect(await simulateCheckin(h.db, { phoneNumberId, now: h.now })).toContain('déjà reçu la question');
  });

  it('retard-client, puis le barber ne répond pas : delai', async () => {
    await sami().texte("Désolé, j'ai du retard");
    await sami().choix('10 min');
    expect(await barberPersonalPhone(h.db, { phoneNumberId })).toBe(PERSO);
    expect(await simulateLateTimeout(h.db, { now: h.now })).toContain('la place est gardée');
    await h.run();
    expect(sami().body()).toContain('Ta place est gardée');
    expect((await h.appointmentsOf(SAMI))[0]!.status).toBe('confirme');
  });

  it.each(['Je le prends', 'Après le suivant', 'Il reprend RDV'])('retard-client, puis barber « %s »', async (bouton) => {
    await sami().texte("Désolé, j'ai du retard");
    await sami().choix('10 min');
    const barber = h.client(PERSO, 'Karim');
    const payload = JSON.stringify(barber.last());
    expect(payload).toContain('peuks_retard_client');
    const code = { 'Je le prends': 'p', 'Après le suivant': 'a', 'Il reprend RDV': 'r' }[bouton];
    const [a] = await h.appointmentsOf(SAMI);
    await barber.pressId(`bc:${a!.id}:${a!.startsAt.getTime()}:${code}`, bouton);
    expect((await h.appointmentsOf(SAMI))[0]!.clientLateDecision).toBe({ p: 'je_le_prends', a: 'apres_le_suivant', r: 'reprend_rdv' }[code!]);
  });

  it('imprevu journee', async () => {
    expect(await simulateImprevu(h.db, { phoneNumberId, args: ['journee'], now: h.now })).toContain('1 RDV annulé');
    await h.run();
    expect(sami().body()).toContain('Karim a un imprévu');
  });

  it('imprevu sur une plage vide', async () => {
    expect(await simulateImprevu(h.db, { phoneNumberId, args: ['17:00', '19:00'], now: h.now })).toContain('aucun RDV à venir');
  });
});
