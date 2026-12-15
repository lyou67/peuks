/**
 * Envoi intelligent : fenêtre de 24 h, choix libre / modèle, plafonds et leurs exceptions,
 * numéro perso d'un barber, idempotence.
 */
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { manualClock } from '../src/clock.js';
import type { Db } from '../src/db/client.js';
import { appointments, barbers, barberWindows, clients, outboundMessages, whatsappNumbers } from '../src/db/schema.js';
import { createSender, type Purpose, type SmartSendRequest } from '../src/whatsapp/sender.js';
import { TEMPLATES, type TemplateMessage } from '../src/whatsapp/templates.js';
import { capReason, chooseMode, isWindowOpen, WINDOW_MS, WINDOW_SAFETY_MS } from '../src/whatsapp/window.js';
import { createTestDb, fakeGraphApi, seedBarber } from './helpers.js';

const NOW = new Date('2026-12-18T14:00:00Z');
const H = 60 * 60_000;
const LIMITS = { maxTemplatesPerBooking: { rappel: 1, confirmation_matin: 1, alerte_retard: 2 }, maxOffersPerFreedSlot: 3 };

describe('fenêtre de 24 h (règles pures)', () => {
  it('ouverte juste après un message du client, fermée après 24 h', () => {
    expect(isWindowOpen(null, NOW)).toBe(false);
    expect(isWindowOpen(new Date(NOW.getTime() - 1 * H), NOW)).toBe(true);
    expect(isWindowOpen(new Date(NOW.getTime() - 23 * H), NOW)).toBe(true);
    expect(isWindowOpen(new Date(NOW.getTime() - 25 * H), NOW)).toBe(false);
  });

  it('considérée fermée dans les 10 dernières minutes (marge de sécurité)', () => {
    const justInside = new Date(NOW.getTime() - (WINDOW_MS - WINDOW_SAFETY_MS) + 1000);
    const inMargin = new Date(NOW.getTime() - (WINDOW_MS - 5 * 60_000));
    expect(isWindowOpen(justInside, NOW)).toBe(true);
    expect(isWindowOpen(inMargin, NOW)).toBe(false);
  });

  it('choix : libre si la fenêtre est ouverte, modèle sinon, rien si pas de modèle', () => {
    expect(chooseMode({ windowOpen: true, hasFree: true, hasTemplate: true })).toBe('libre');
    expect(chooseMode({ windowOpen: false, hasFree: true, hasTemplate: true })).toBe('modele');
    expect(chooseMode({ windowOpen: false, hasFree: true, hasTemplate: false })).toBeNull();
  });

  it('plafond PAR TYPE : 1 rappel, 1 message de 10h, 2 alertes ; jamais un message libre, jamais l’imprévu', () => {
    const at = (purpose: Purpose, mode: 'libre' | 'modele', paid: number, offers = 0) =>
      capReason({ purpose, mode, paidTemplatesOfPurpose: paid, offersForSlot: offers }, LIMITS);
    expect(at('rappel', 'modele', 0)).toBeNull();
    expect(at('rappel', 'modele', 1)).toBe('plafond_modeles');
    expect(at('confirmation_matin', 'modele', 1)).toBe('plafond_modeles');
    expect(at('alerte_retard', 'modele', 1)).toBeNull();
    expect(at('alerte_retard', 'modele', 2)).toBe('plafond_modeles');
    expect(at('alerte_retard', 'libre', 3)).toBeNull();
    expect(at('rappel', 'libre', 5)).toBeNull();
    expect(at('imprevu', 'modele', 10)).toBeNull();
    expect(at('conversation', 'libre', 10)).toBeNull();
    expect(at('place_liberee', 'modele', 10, 2)).toBeNull();
    expect(at('place_liberee', 'libre', 0, 3)).toBe('plafond_offres');
  });
});

describe('smartSend (avec la base)', () => {
  let db: Db;
  let seed: Awaited<ReturnType<typeof seedBarber>>;
  let meta: ReturnType<typeof fakeGraphApi>;
  let clock: ReturnType<typeof manualClock>;
  let sender: ReturnType<typeof createSender>;
  let client: typeof clients.$inferSelect;
  let apptId: string;
  let from: { id: string; phoneNumberId: string };
  let n = 0;

  beforeEach(async () => {
    ({ db } = await createTestDb());
    seed = await seedBarber(db);
    from = { id: seed.number.id, phoneNumberId: seed.number.phoneNumberId };
    meta = fakeGraphApi();
    clock = manualClock(NOW);
    sender = createSender(db, meta.api, { clock, limits: LIMITS });
    [client] = (await db.insert(clients).values({ whatsappNumberId: seed.number.id, waId: '33600000001', firstName: 'Sami' }).returning()) as [
      typeof clients.$inferSelect,
    ];
    const [appt] = await db
      .insert(appointments)
      .values({
        barberId: seed.barber.id,
        clientId: client.id,
        startsAt: new Date('2026-12-19T13:00:00Z'),
        endsAt: new Date('2026-12-19T13:30:00Z'),
        status: 'confirme',
      })
      .returning();
    apptId = appt!.id;
  });

  const alerte: TemplateMessage = {
    def: TEMPLATES.alerteRetard,
    params: { barber: 'Karim', heure_prevue: '14h', nouvelle_heure: '14h20' },
    buttonIds: [],
  };
  const rappel: TemplateMessage = {
    def: TEMPLATES.rappelVeille,
    params: { heure: '14h', barber: 'Karim', prestation: 'coupe' },
    buttonIds: ['rappel:oui', 'rappel:non'],
  };

  const req = (over: Partial<SmartSendRequest> = {}): SmartSendRequest => ({
    from,
    to: { kind: 'client', clientId: client.id, waId: client.waId },
    purpose: 'alerte_retard',
    sendKey: `k${++n}`,
    appointmentId: apptId,
    template: alerte,
    ...over,
  });

  const clientWrote = (hoursAgo: number) =>
    db.update(clients).set({ lastMessageAt: new Date(NOW.getTime() - hoursAgo * H) }).where(eq(clients.id, client.id));

  it('fenêtre ouverte → message libre (catégorie service), même texte et mêmes boutons', async () => {
    await clientWrote(2);
    const r = await sender.smartSend(req({ purpose: 'rappel', template: rappel }));
    expect(r).toMatchObject({ outcome: 'envoye', mode: 'libre' });
    const p = meta.sent[0]!.payload as { type: string; interactive: { body: { text: string }; action: { buttons: { reply: { id: string; title: string } }[] } } };
    expect(p.type).toBe('interactive');
    expect(p.interactive.body.text).toBe('Rappel : RDV demain à 14h avec Karim (coupe). Tu viens ?');
    expect(p.interactive.action.buttons.map((b) => b.reply)).toEqual([
      { id: 'rappel:oui', title: 'Je viens' },
      { id: 'rappel:non', title: "J'annule" },
    ]);
    const [row] = await db.select().from(outboundMessages);
    expect(row).toMatchObject({ category: 'service', type: 'buttons', purpose: 'rappel', appointmentId: apptId, clientId: client.id });
  });

  it('fenêtre fermée → modèle utility, variables nommées et payloads des boutons', async () => {
    await clientWrote(30);
    const r = await sender.smartSend(req({ purpose: 'rappel', template: rappel }));
    expect(r).toMatchObject({ outcome: 'envoye', mode: 'modele' });
    expect(meta.sent[0]!.payload).toMatchObject({
      type: 'template',
      template: {
        name: 'peuks_rappel_veille',
        language: { code: 'fr' },
        components: [
          { type: 'body', parameters: [{ type: 'text', parameter_name: 'heure', text: '14h' }, { parameter_name: 'barber' }, { parameter_name: 'prestation' }] },
          { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'rappel:oui' }] },
          { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: 'rappel:non' }] },
        ],
      },
    });
    const [row] = await db.select().from(outboundMessages);
    expect(row).toMatchObject({ category: 'utility', type: 'template', messageKey: 'peuks_rappel_veille' });
  });

  it('fenêtre fermée et pas de modèle → rien ne part', async () => {
    const r = await sender.smartSend(req({ template: null, free: { key: 'x', content: { type: 'text', body: 'Salut' } } }));
    expect(r).toEqual({ outcome: 'non_envoye', reason: 'fenetre_fermee' });
    expect(meta.sent).toHaveLength(0);
  });

  it('la fenêtre est celle du couple (numéro Peuks, client) : un message sur un AUTRE numéro ne l’ouvre pas', async () => {
    const other = await seedBarber(db, { phoneNumberId: '222222222', firstName: 'Yanis' });
    await db.insert(clients).values({ whatsappNumberId: other.number.id, waId: client.waId, lastMessageAt: new Date(NOW.getTime() - H) });
    const r = await sender.smartSend(req());
    expect(r).toMatchObject({ outcome: 'envoye', mode: 'modele' });
  });

  it('plafond par type : 1 rappel, 2 alertes de retard ; le 2e rappel et la 3e alerte ne partent pas', async () => {
    expect(await sender.smartSend(req({ purpose: 'rappel', template: rappel }))).toMatchObject({ outcome: 'envoye' });
    expect(await sender.smartSend(req({ purpose: 'rappel', template: rappel }))).toEqual({ outcome: 'non_envoye', reason: 'plafond_modeles' });
    expect(await sender.smartSend(req())).toMatchObject({ outcome: 'envoye' });
    expect(await sender.smartSend(req())).toMatchObject({ outcome: 'envoye' });
    expect(await sender.smartSend(req())).toEqual({ outcome: 'non_envoye', reason: 'plafond_modeles' });
    expect(meta.sent).toHaveLength(3);
  });

  it('les types ne se mangent pas entre eux : le rappel envoyé ne bloque ni le message de 10h ni les alertes', async () => {
    const matin: TemplateMessage = {
      def: TEMPLATES.confirmationMatin,
      params: { heure: '14h', barber: 'Karim', heure_limite: '10h' },
      buttonIds: ['rappel:oui', 'rappel:non'],
    };
    expect(await sender.smartSend(req({ purpose: 'rappel', template: rappel }))).toMatchObject({ outcome: 'envoye' });
    expect(await sender.smartSend(req({ purpose: 'confirmation_matin', template: matin }))).toMatchObject({ outcome: 'envoye' });
    expect(await sender.smartSend(req({ purpose: 'confirmation_matin', template: matin }))).toEqual({ outcome: 'non_envoye', reason: 'plafond_modeles' });
    expect(await sender.smartSend(req())).toMatchObject({ outcome: 'envoye' });
  });

  it('plafond atteint : un message libre passe encore si la fenêtre est ouverte', async () => {
    for (let i = 0; i < 3; i++) await sender.smartSend(req());
    await clientWrote(1);
    expect(await sender.smartSend(req())).toMatchObject({ outcome: 'envoye', mode: 'libre' });
  });

  it('un modèle refusé par Meta ne compte pas dans le plafond', async () => {
    meta.failNextSend();
    expect(await sender.smartSend(req())).toMatchObject({ outcome: 'echec' });
    for (let i = 0; i < 2; i++) expect(await sender.smartSend(req())).toMatchObject({ outcome: 'envoye' });
    expect(await sender.smartSend(req())).toEqual({ outcome: 'non_envoye', reason: 'plafond_modeles' });
  });

  it('l’imprévu passe toujours, même plafond atteint', async () => {
    for (let i = 0; i < 3; i++) await sender.smartSend(req());
    const imprevu: TemplateMessage = { def: TEMPLATES.imprevu, params: { barber: 'Karim', jour: 'samedi 19 déc.', heure: '14h' }, buttonIds: ['imprevu:reprendre'] };
    expect(await sender.smartSend(req({ purpose: 'imprevu', template: imprevu }))).toMatchObject({ outcome: 'envoye', mode: 'modele' });
  });

  it('les réponses au client passent toujours (send), même plafond atteint', async () => {
    for (let i = 0; i < 3; i++) await sender.smartSend(req());
    const r = await sender.send({ from, to: client.waId, clientId: client.id, appointmentId: apptId, category: 'service', messageKey: 'menu', content: { type: 'text', body: 'Salut' } });
    expect(r.ok).toBe(true);
  });

  it('places libérées : comptées à part, 3 offres max par créneau libéré', async () => {
    for (let i = 0; i < 3; i++) await sender.smartSend(req()); // plafond du RDV atteint : sans effet sur les offres
    const offre = (k: string, slot: string) =>
      sender.smartSend(
        req({
          purpose: 'place_liberee',
          appointmentId: null,
          freedSlotKey: slot,
          sendKey: k,
          template: { def: TEMPLATES.placeLiberee, params: { barber: 'Karim', jour: 'samedi', heure: '15h30' }, buttonIds: ['prendre'] },
        }),
      );
    for (let i = 0; i < 3; i++) expect(await offre(`o${i}`, 'karim@15h30')).toMatchObject({ outcome: 'envoye' });
    expect(await offre('o4', 'karim@15h30')).toEqual({ outcome: 'non_envoye', reason: 'plafond_offres' });
    expect(await offre('o5', 'karim@16h')).toMatchObject({ outcome: 'envoye' });
  });

  it('idempotence : la même clé d’envoi ne part qu’une fois', async () => {
    const first = await sender.smartSend(req({ sendKey: 'alerte:1' }));
    const second = await sender.smartSend(req({ sendKey: 'alerte:1' }));
    expect(first).toMatchObject({ outcome: 'envoye' });
    expect(second).toMatchObject({ outcome: 'deja_envoye' });
    expect(meta.sent).toHaveLength(1);
  });

  it('idempotence : après un REFUS de Meta, la même clé peut repartir (nouvelle tentative)', async () => {
    meta.failNextSend();
    expect(await sender.smartSend(req({ sendKey: 'alerte:2' }))).toMatchObject({ outcome: 'echec' });
    expect(await sender.smartSend(req({ sendKey: 'alerte:2' }))).toMatchObject({ outcome: 'envoye' });
  });

  it('le numéro perso d’un barber n’est jamais traité comme un client', async () => {
    await db.update(barbers).set({ personalPhone: client.waId }).where(eq(barbers.id, seed.barber.id));
    expect(await sender.smartSend(req())).toEqual({ outcome: 'non_envoye', reason: 'pas_un_client' });
    expect(meta.sent).toHaveLength(0);
  });

  it('message au barber : fenêtre de SON couple (numéro Peuks, barber), jamais plafonné', async () => {
    await db.update(barbers).set({ personalPhone: '33611111111' }).where(eq(barbers.id, seed.barber.id));
    const verif: TemplateMessage = { def: TEMPLATES.verifRetard, params: { heure: '16h' }, buttonIds: ['v:oui', 'v:10', 'v:20'] };
    const toBarber = (k: string) =>
      sender.smartSend({ from, to: { kind: 'barber', barberId: seed.barber.id, waId: '33611111111' }, purpose: 'barber', sendKey: k, template: verif });
    expect(await toBarber('b1')).toMatchObject({ outcome: 'envoye', mode: 'modele' });
    await db.insert(barberWindows).values({ whatsappNumberId: seed.number.id, barberId: seed.barber.id, lastInboundAt: new Date(NOW.getTime() - H) });
    expect(await toBarber('b2')).toMatchObject({ outcome: 'envoye', mode: 'libre' });
    const rows = await db.select().from(outboundMessages);
    expect(rows.every((r) => r.barberRecipientId === seed.barber.id && r.clientId === null)).toBe(true);
  });

  it('simulation : rien ne part chez Meta, le message est enregistré « simule »', async () => {
    const { createDryRunGraphApi } = await import('../src/whatsapp/dry-run.js');
    const printed: string[] = [];
    const dry = createSender(db, createDryRunGraphApi((t) => printed.push(t)), { clock });
    expect(await dry.smartSend(req())).toMatchObject({ outcome: 'envoye', simulated: true, mode: 'modele' });
    expect(printed[0]).toContain('MODÈLE peuks_alerte_retard');
    expect(printed[0]).toContain('{{nouvelle_heure}} = 14h20');
    const [row] = await db.select().from(outboundMessages);
    expect(row!.status).toBe('simule');
    expect(meta.sent).toHaveLength(0);
  });

  it('numéro inactif ou autre salon : un barber d’un AUTRE salon reste un client ici', async () => {
    const other = await seedBarber(db, { phoneNumberId: '333333333', firstName: 'Ali' });
    await db.update(barbers).set({ personalPhone: client.waId }).where(eq(barbers.id, other.barber.id));
    await db.update(whatsappNumbers).set({ active: true }).where(eq(whatsappNumbers.id, seed.number.id));
    expect(await sender.smartSend(req())).toMatchObject({ outcome: 'envoye' });
  });
});
