/**
 * Suivi du coût : facturation lue dans le champ `pricing` des statuts Meta, tarifs de la config,
 * rapport par RDV / par numéro / par mois.
 */
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app.js';
import { parseEuroToMicros, readConfig, readMetaPrices } from '../src/config.js';
import { billingOf, buildCostReport, formatMicros, loadCostReport, messageCostMicros, monthRange, type MessageForReport } from '../src/costs/costs.js';
import type { Db } from '../src/db/client.js';
import { appointments, clients, outboundMessages } from '../src/db/schema.js';
import { PRICING_PRESETS } from '../src/whatsapp/fake-webhooks.js';
import { createSender } from '../src/whatsapp/sender.js';
import { signBody } from '../src/whatsapp/signature.js';
import { createTestDb, fakeGraphApi, seedBarber, statusWebhook } from './helpers.js';

const PRICES = { utility: 28300, service: 28300, marketing: 70000 };
const row = (over: Partial<MessageForReport> = {}): MessageForReport => ({
  status: 'delivered',
  type: 'template',
  billable: null,
  pricingType: null,
  pricingCategory: null,
  pricingSubtype: null,
  numberLabel: '+33 6 00 00 00 01',
  appointmentId: null,
  ...over,
});

describe('facturation (pricing Meta)', () => {
  it('pricing.type est la source de vérité', () => {
    expect(billingOf(row({ pricingType: 'regular', pricingCategory: 'utility' }))).toBe('payant');
    expect(billingOf(row({ pricingType: 'free_customer_service', pricingCategory: 'service' }))).toBe('gratuit');
    expect(billingOf(row({ pricingType: 'free_entry_point' }))).toBe('gratuit');
    // `billable` ne sert que si `type` est absent (anciens webhooks).
    expect(billingOf(row({ pricingType: 'regular', billable: false }))).toBe('payant');
    expect(billingOf(row({ billable: true }))).toBe('payant');
    expect(billingOf(row())).toBe('inconnu');
    expect(billingOf(row({ status: 'simule', pricingType: 'regular' }))).toBe('simule');
    expect(billingOf(row({ status: 'failed' }))).toBe('echec');
  });

  it('coût : tarif de la catégorie, 0 si gratuit, null si le tarif manque', () => {
    expect(messageCostMicros(row({ pricingType: 'regular', pricingCategory: 'utility' }), PRICES)).toBe(28300);
    expect(messageCostMicros(row({ pricingType: 'regular', pricingCategory: 'marketing' }), PRICES)).toBe(70000);
    expect(messageCostMicros(row({ pricingType: 'free_customer_service', pricingCategory: 'service' }), PRICES)).toBe(0);
    expect(messageCostMicros(row({ pricingType: 'regular', pricingCategory: 'authentication' }), PRICES)).toBeNull();
  });

  it('tarifs lus dans la configuration, en micro-euros (pas d’arrondi flottant)', () => {
    expect(parseEuroToMicros('0.0283', 'X')).toBe(28300);
    expect(parseEuroToMicros('0,0283', 'X')).toBe(28300);
    expect(parseEuroToMicros('1', 'X')).toBe(1_000_000);
    expect(() => parseEuroToMicros('abc', 'X')).toThrow(/montant en euros/);
    expect(readMetaPrices({ META_PRICE_UTILITY_EUR: '0.03', META_PRICE_SERVICE_EUR: '' })).toEqual({ utility: 30000 });
    expect(formatMicros(28300)).toBe('0,0283 €');
  });

  it('la config a des valeurs par défaut pour les plafonds et refuse une valeur absurde', () => {
    const env = { DATABASE_URL: 'x', GRAPH_API_VERSION: 'v27.0', META_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'v', WHATSAPP_DRY_RUN: 'true' };
    expect(readConfig(env)).toMatchObject({
      maxReminderTemplatesPerBooking: 1,
      maxMorningTemplatesPerBooking: 1,
      maxDelayAlertsPerBooking: 2,
      maxOffersPerFreedSlot: 6,
      lateCancelHours: 3,
      waitlistOfferMinutes: 30,
      waitlistWaveSize: 3,
      workerPollMs: 1000,
      metaPrices: {},
    });
    expect(() => readConfig({ ...env, MAX_REMINDER_TEMPLATES_PER_BOOKING: '-1' })).toThrow(/MAX_REMINDER_TEMPLATES_PER_BOOKING/);
    expect(() => readConfig({ ...env, LATE_CANCEL_HOURS: 'abc' })).toThrow(/LATE_CANCEL_HOURS/);
  });

  it('rapport : coût par RDV, par numéro, payants contre gratuits', () => {
    const r = buildCostReport(
      '2026-12',
      [
        row({ appointmentId: 'r1', pricingType: 'regular', pricingCategory: 'utility' }),
        row({ appointmentId: 'r1', type: 'buttons', pricingType: 'free_customer_service', pricingCategory: 'service', pricingSubtype: 'free_tier' }),
        row({ appointmentId: 'r2', type: 'list', pricingType: 'regular', pricingCategory: 'service' }),
        row({ numberLabel: '+33 6 00 00 00 02', type: 'text', pricingType: 'free_customer_service', pricingSubtype: 'free_tier' }),
        row({ appointmentId: 'r2', status: 'simule' }),
      ],
      4,
      PRICES,
    );
    expect(r.total).toMatchObject({ messages: 5, templates: 2, payants: 2, gratuits: 2, simules: 1, freeTier: 2, costMicros: 56600 });
    expect(r.byAppointment.get('r1')).toMatchObject({ payants: 1, gratuits: 1, costMicros: 28300 });
    expect(r.byNumber.get('+33 6 00 00 00 02')).toMatchObject({ messages: 1, costMicros: 0 });
    expect(r.withoutAppointment.messages).toBe(1);
    expect(r.costPerBookingMicros).toBe(14150);
  });

  it('mois en heure de Paris (minuit local, hiver et été)', () => {
    expect(monthRange('2026-12')).toEqual({ from: new Date('2026-11-30T23:00:00Z'), to: new Date('2026-12-31T23:00:00Z') });
    expect(monthRange('2026-07').from).toEqual(new Date('2026-06-30T22:00:00Z'));
    expect(() => monthRange('2026-13')).toThrow(/Mois invalide/);
  });
});

describe('webhooks de statut avec pricing → base', () => {
  const SECRET = 'secret';
  let db: Db;
  let app: App;
  let seed: Awaited<ReturnType<typeof seedBarber>>;

  beforeEach(async () => {
    ({ db } = await createTestDb());
    seed = await seedBarber(db);
    app = buildApp({ db, sender: createSender(db, fakeGraphApi().api), metaAppSecret: SECRET, whatsappVerifyToken: 'v', logLevel: 'silent' });
  });

  async function post(payload: unknown) {
    const body = JSON.stringify(payload);
    await app.inject({ method: 'POST', url: '/webhook', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(body, SECRET) }, payload: body });
    await app.drainBackground();
  }

  async function outbound(wamid: string, over: Partial<typeof outboundMessages.$inferInsert> = {}) {
    await db.insert(outboundMessages).values({ whatsappNumberId: seed.number.id, category: 'utility', type: 'template', messageKey: 'm', wamid, status: 'sent', ...over });
  }

  it('enregistre type, catégorie et sous-type de facturation', async () => {
    await outbound('wamid.A');
    await post(statusWebhook({ wamid: 'wamid.A', status: 'delivered', pricing: PRICING_PRESETS.utility }));
    const [r] = await db.select().from(outboundMessages);
    expect(r).toMatchObject({ status: 'delivered', pricingType: 'regular', pricingCategory: 'utility', billable: true });
  });

  it('garde la facturation même si le statut arrive dans le désordre (read avant delivered avec pricing)', async () => {
    await outbound('wamid.B');
    await post(statusWebhook({ wamid: 'wamid.B', status: 'read' }));
    await post(statusWebhook({ wamid: 'wamid.B', status: 'delivered', pricing: PRICING_PRESETS.gratuit }));
    const [r] = await db.select().from(outboundMessages);
    expect(r).toMatchObject({ status: 'read', pricingType: 'free_customer_service', pricingSubtype: 'free_tier' });
  });

  it('le rapport du mois compte le RDV, le message payant et son coût', async () => {
    const [client] = await db.insert(clients).values({ whatsappNumberId: seed.number.id, waId: '33600000001' }).returning();
    const [appt] = await db
      .insert(appointments)
      .values({ barberId: seed.barber.id, clientId: client!.id, startsAt: new Date('2026-12-19T13:00:00Z'), endsAt: new Date('2026-12-19T13:30:00Z'), status: 'confirme', source: 'bot' })
      .returning();
    await outbound('wamid.C', { appointmentId: appt!.id });
    await post(statusWebhook({ wamid: 'wamid.C', status: 'sent', pricing: PRICING_PRESETS.utility }));
    // Le mois des données de test = mois de création (aujourd'hui).
    const [{ createdAt }] = (await db.select({ createdAt: outboundMessages.createdAt }).from(outboundMessages).where(eq(outboundMessages.wamid, 'wamid.C'))) as [{ createdAt: Date }];
    const month = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit' }).format(createdAt);
    const r = await loadCostReport(db, month, PRICES);
    expect(r.bookings).toBe(1);
    expect(r.total).toMatchObject({ payants: 1, costMicros: 28300 });
    expect(r.costPerBookingMicros).toBe(28300);
  });
});
