/**
 * Imprévu du barber (étape 4C, CLAUDE.md §4.7), de bout en bout : annulation, message au client
 * (libre ou modèle, jamais bloqué par un plafond), collègue, autre jour, « J'annule ».
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installDemoAgenda } from '../src/db/demo-agenda.js';
import { parisDateTime } from '../src/agenda/time.js';
import { applyImprevu, findColleagueSlot, listAffected } from '../src/imprevu/imprevu.js';
import { appointments, barbers, clients, outboundMessages, salons, services } from '../src/db/schema.js';
import { canDeclareImprevu } from '../src/web/permissions.js';
import { createHarness, type Harness } from './harness.js';

/** Mardi 15 décembre 2026. */
const DAY = '2026-12-15';
const at = (h: number, m = 0) => parisDateTime(DAY, h * 60 + m);
const SAMI = '33700000001';

let h: Harness;
let sami: ReturnType<Harness['client']>;
let serviceId: string;

beforeEach(async () => {
  h = await createHarness();
  sami = h.client(SAMI, 'Sami');
  const rows = await h.db.select().from(services).where(eq(services.barberId, h.karim.barber.id));
  serviceId = rows.find((s) => s.name === 'Coupe')!.id;
  h.setNow(at(11));
});
afterEach(async () => {
  await h.close();
});

async function rdv(hour: number, opts: { waId?: string; window?: boolean } = {}) {
  const [client] = await h.db
    .insert(clients)
    .values({
      whatsappNumberId: h.karim.number.id,
      waId: opts.waId ?? SAMI,
      firstName: 'Sami',
      lastMessageAt: opts.window === false ? at(-72) : at(10),
      rgpdNoticeSentAt: at(9),
    })
    .returning();
  const [a] = await h.db
    .insert(appointments)
    .values({ barberId: h.karim.barber.id, clientId: client!.id, serviceId, startsAt: at(hour), endsAt: at(hour, 30), status: 'confirme' })
    .returning();
  return a!;
}

const row = async (id: string) => (await h.db.select().from(appointments).where(eq(appointments.id, id)))[0]!;
const declare = async (from = 14, to = 19) => {
  const res = await applyImprevu(h.db, { barberId: h.karim.barber.id, start: at(from), end: at(to), now: h.now });
  await h.run();
  return res;
};

/** Yanis, collègue de Karim, mêmes horaires et mêmes prestations. */
async function addYanis(opts: { status?: 'salarie' | 'loueur'; ownReferral?: boolean; salonReferral?: boolean } = {}) {
  const [y] = await h.db
    .insert(barbers)
    .values({ salonId: h.karim.salon.id, firstName: 'Yanis', status: opts.status ?? 'salarie', colleagueReferralEnabled: opts.ownReferral ?? false })
    .returning();
  await installDemoAgenda(h.db, { barberId: y!.id, salonId: h.karim.salon.id, today: '2026-12-14', address: '12 rue Oberkampf, 75011 Paris' });
  await h.db.update(salons).set({ colleagueReferralEnabled: opts.salonReferral ?? true }).where(eq(salons.id, h.karim.salon.id));
  return y!;
}

describe('déclarer', () => {
  it('seuls les RDV à venir sur la plage sont touchés', async () => {
    const before = await rdv(12, { waId: '33700000002' });
    const inside = await rdv(15);
    expect((await listAffected(h.db, { barberId: h.karim.barber.id, start: at(14), end: at(19), now: h.now })).map((x) => x.id)).toEqual([inside.id]);
    expect(await declare()).toEqual({ ok: true, cancelled: 1 });
    expect((await row(before.id)).status).toBe('confirme');
    expect(await row(inside.id)).toMatchObject({ status: 'annule', cancelledBy: 'barber' });
  });

  it('un RDV déjà commencé n’est pas annulé', async () => {
    const started = await rdv(15);
    h.setNow(at(15, 10));
    expect(await declare()).toEqual({ ok: true, cancelled: 0 });
    expect((await row(started.id)).status).toBe('confirme');
  });

  it('les RDV d’un autre barber ne sont jamais touchés', async () => {
    const yanis = await addYanis();
    const [other] = await h.db.insert(appointments).values({ barberId: yanis.id, startsAt: at(15), endsAt: at(15, 30), status: 'confirme' }).returning();
    await declare();
    expect((await row(other!.id)).status).toBe('confirme');
  });

  it('jamais une annulation tardive pour le client', async () => {
    await rdv(14);
    h.setNow(at(13, 30));
    await declare();
    expect(await h.clientRow(SAMI)).toMatchObject({ lateCancelCount: 0, lateRebookCount: 0 });
  });

  it('aucune place proposée à la liste d’attente', async () => {
    await rdv(15);
    await declare();
    expect(await h.jobsOf('place_liberee')).toEqual([]);
  });
});

describe('le message au client', () => {
  it('fenêtre ouverte, sans collègue : message libre [Autre jour] [J’annule]', async () => {
    const a = await rdv(15);
    await declare();
    expect(sami.sent()).toHaveLength(1);
    expect(sami.last().type).toBe('interactive');
    expect(sami.body()).toBe('Désolé, Karim a un imprévu et ne peut pas te prendre mardi 15 déc. à 15h. On te trouve un autre créneau ?');
    expect(sami.titles()).toEqual(['Autre jour', "J'annule"]);
    expect((await row(a.id)).imprevuNotifiedAt).not.toBeNull();
  });

  it('report activé et collègue libre : [Prendre avec Yanis] en premier, avec son heure', async () => {
    await addYanis();
    await rdv(15);
    await declare();
    expect(sami.titles()).toEqual(['Prendre avec Yanis', 'Autre jour', "J'annule"]);
    expect(sami.body()).toContain('Yanis peut te prendre à 15h.');
  });

  it('report coupé par le gérant : pas de collègue', async () => {
    await addYanis({ salonReferral: false });
    await rdv(15);
    await declare();
    expect(sami.titles()).toEqual(['Autre jour', "J'annule"]);
  });

  it('collègue loueur : proposé seulement s’il a activé « recevoir » (« envoyer » ne suffit pas)', async () => {
    const yanis = await addYanis({ status: 'loueur', ownReferral: true });
    const a = await rdv(15);
    expect(await findColleagueSlot(h.db, { appointmentId: a.id, now: h.now })).toBeNull();
    await h.db.update(barbers).set({ colleagueReceiveEnabled: true }).where(eq(barbers.id, yanis.id));
    expect((await findColleagueSlot(h.db, { appointmentId: a.id, now: h.now }))?.barberName).toBe('Yanis');
  });

  it('collègue qui ne fait pas cette prestation : pas proposé', async () => {
    const yanis = await addYanis();
    await h.db.update(services).set({ active: false }).where(eq(services.barberId, yanis.id));
    const a = await rdv(15);
    expect(await findColleagueSlot(h.db, { appointmentId: a.id, now: h.now })).toBeNull();
  });

  it('fenêtre fermée : modèle utility, puis les choix au clic sur « Reprendre RDV »', async () => {
    const a = await rdv(15, { window: false });
    await declare();
    expect(sami.last().type).toBe('template');
    expect(sami.body()).toContain('peuks_imprevu');
    await sami.pressId(`im:${a.id}:r`, 'Reprendre RDV');
    expect(sami.body()).toBe('Ton RDV de mardi 15 déc. à 15h est annulé. On fait comment ?');
    expect(sami.titles()).toEqual(['Autre jour', "J'annule"]);
  });

  it('part même si le RDV a déjà atteint tous ses plafonds de modèles payants', async () => {
    const a = await rdv(15, { window: false });
    const client = await h.clientRow(SAMI);
    const paid = (purpose: 'rappel' | 'confirmation_matin' | 'alerte_retard', i: number) => ({
      whatsappNumberId: h.karim.number.id,
      clientId: client.id,
      appointmentId: a.id,
      category: 'utility' as const,
      messageKey: 'x',
      type: 'template' as const,
      purpose,
      status: 'sent' as const,
      sendKey: `deja:${purpose}:${i}`,
    });
    await h.db.insert(outboundMessages).values([paid('rappel', 1), paid('confirmation_matin', 1), paid('alerte_retard', 1), paid('alerte_retard', 2)] as never);
    await declare();
    expect(sami.sent()).toHaveLength(1);
    expect(sami.body()).toContain('peuks_imprevu');
  });

  it('refus de Meta : pas noté « prévenu », la tâche réessaie, un seul message au final', async () => {
    const a = await rdv(15);
    h.meta.failNextSend();
    await declare();
    expect((await row(a.id)).imprevuNotifiedAt).toBeNull();
    await h.at(at(11, 2));
    expect((await row(a.id)).imprevuNotifiedAt).not.toBeNull();
    expect(sami.sent()).toHaveLength(1);
  });
});

describe('les choix du client', () => {
  it('« Autre jour » : les jours de Karim, avec la même prestation', async () => {
    await rdv(15);
    await declare();
    await sami.choix('Autre jour');
    expect(sami.body()).toContain('Coupe');
    await sami.choix('Mercredi 16 déc.');
    await sami.choix('10h');
    await sami.choix('Oui');
    expect(sami.body()).toContain("C'est calé avec Karim");
  });

  it('« J’annule » : un mot, et rien de plus', async () => {
    await rdv(15);
    await declare();
    await sami.choix("J'annule");
    expect(sami.body()).toBe('Pas de souci, et encore désolé. Écris-moi quand tu veux reprendre un RDV.');
    expect(await h.appointmentsOf(SAMI)).toMatchObject([{ status: 'annule', cancelledBy: 'barber' }]);
  });

  it('« Prendre avec Yanis » : récap d’abord, le RDV n’existe qu’après « Oui »', async () => {
    const yanis = await addYanis();
    await rdv(15);
    await declare();
    await sami.choix('Prendre avec Yanis');
    expect(sami.body()).toBe("Mardi 15 déc. à 15h avec Yanis, coupe, c'est bon ?");
    expect(sami.titles()).toEqual(['Oui', 'Changer']);
    expect(await h.appointmentsOf(SAMI)).toHaveLength(1);

    await sami.choix('Oui');
    const mine = await h.appointmentsOf(SAMI);
    expect(mine).toHaveLength(2);
    expect(mine.find((x) => x.barberId === yanis.id)).toMatchObject({ status: 'confirme', source: 'report_collegue', startsAt: at(15) });
    expect(sami.body()).toContain("C'est calé avec Yanis");
    expect(sami.body()).toContain('Pour modifier ou annuler, écris-moi ici.');
  });

  it('double clic sur « Oui » : un seul RDV chez Yanis', async () => {
    await addYanis();
    await rdv(15);
    await declare();
    await sami.choix('Prendre avec Yanis');
    const recap = sami.last();
    await sami.choix('Oui', recap);
    const count = sami.sent().length;
    await sami.choix('Oui', recap);
    expect(await h.appointmentsOf(SAMI)).toHaveLength(2);
    expect(sami.sent()).toHaveLength(count);
  });

  it('créneau pris chez Yanis entre le récap et le « Oui » : nouveau récap, à une autre heure', async () => {
    const yanis = await addYanis();
    await rdv(15);
    await declare();
    await sami.choix('Prendre avec Yanis');
    await h.db.insert(appointments).values({ barberId: yanis.id, startsAt: at(15), endsAt: at(15, 30), status: 'confirme' });
    await sami.choix('Oui');
    expect(await h.appointmentsOf(SAMI)).toHaveLength(1);
    expect(sami.body()).toContain('avec Yanis');
    expect(sami.body()).not.toContain('à 15h avec Yanis');
    expect(sami.titles()).toEqual(['Oui', 'Changer']);
  });

  it('les boutons d’imprévu d’un autre client sont sans effet', async () => {
    await addYanis();
    const a = await rdv(15);
    await declare();
    const other = h.client('33799999999', 'Autre');
    await other.pressId(`im:${a.id}:c`);
    expect(await h.appointmentsOf('33799999999')).toEqual([]);
    expect(JSON.stringify(other.sent())).not.toContain('avec Yanis');
  });
});

describe('qui peut déclencher', () => {
  const salonId = 's1';
  const loueur = { id: 'b1', salonId, status: 'loueur' as const };
  const salarie = { id: 'b2', salonId, status: 'salarie' as const };
  const apprenti = { id: 'b3', salonId, status: 'apprenti' as const };
  const gerant = { linkId: 'l', role: 'gerant' as const, salonId, barberId: null, managerBarberId: null, cuts: false };
  const self = (barberId: string) => ({ linkId: 'l', role: 'barber' as const, salonId, barberId, managerBarberId: null, cuts: false });

  it.each([
    ['gérant → loueur', gerant, loueur, false],
    ['gérant → salarié', gerant, salarie, true],
    ['gérant → apprenti', gerant, apprenti, true],
    ['gérant d’un autre salon → salarié', { ...gerant, salonId: 's2' }, salarie, false],
    ['loueur → son agenda', self('b1'), loueur, true],
    ['salarié → l’agenda du loueur', self('b2'), loueur, false],
    ['loueur → l’agenda du salarié', self('b1'), salarie, false],
    ['salarié → son agenda', self('b2'), salarie, true],
  ])('%s : %s', (_label, principal, barber, expected) => {
    expect(canDeclareImprevu(principal as Parameters<typeof canDeclareImprevu>[0], barber)).toBe(expected);
  });
});
