/**
 * Report vers un collègue (§4.1), de bout en bout : le barber est complet, un collègue a de la
 * place. Même numéro : tout dans la conversation. Autre numéro : lien wa.me avec un code.
 *
 * Lundi 14 décembre 2026, 9h. Karim est rempli mardi 15 ; Yanis a les mêmes horaires et prestations.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadPlanning } from '../src/agenda/day.js';
import { installDemoAgenda } from '../src/db/demo-agenda.js';
import { parisDateTime } from '../src/agenda/time.js';
import { appointments, barbers, clients, conversations, referralCodes, salons, services, timeBlocks, waitlistEntries, whatsappNumbers } from '../src/db/schema.js';
import { loadFigures } from '../src/summary/figures.js';
import { createHarness, type Harness, type Payload } from './harness.js';

const DAY = '2026-12-15';
const at = (h: number, m = 0, day = DAY) => parisDateTime(day, h * 60 + m);
const SAMI = '33700000001';
const YANIS_NUMBER = '222222222';
const EVER = { from: new Date(0), to: new Date('2100-01-01T00:00:00Z') };

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await h.close();
});

async function addColleague(opts: { name?: string; status?: 'salarie' | 'loueur'; ownNumber?: string; receive?: boolean; send?: boolean } = {}) {
  const [b] = await h.db
    .insert(barbers)
    .values({
      salonId: h.karim.salon.id,
      firstName: opts.name ?? 'Yanis',
      status: opts.status ?? 'salarie',
      colleagueReferralEnabled: opts.send ?? false,
      colleagueReceiveEnabled: opts.receive ?? false,
    })
    .returning();
  await installDemoAgenda(h.db, { barberId: b!.id, salonId: h.karim.salon.id, today: '2026-12-14', address: '12 rue Oberkampf, 75011 Paris' });
  await h.db.update(services).set({ priceCents: 2200 }).where(and(eq(services.barberId, b!.id), eq(services.name, 'Coupe')));
  if (opts.ownNumber) {
    await h.db
      .insert(whatsappNumbers)
      .values({ phoneNumberId: opts.ownNumber, displayPhoneNumber: '+33 7 00 00 00 99', barberId: b!.id, kind: 'test' });
  }
  return b!;
}

const salonReport = (on: boolean) => h.db.update(salons).set({ colleagueReferralEnabled: on }).where(eq(salons.id, h.karim.salon.id));
const setKarim = (values: Partial<typeof barbers.$inferInsert>) => h.db.update(barbers).set(values).where(eq(barbers.id, h.karim.barber.id));

/** Des RDV qui occupent toute la journée de ce barber (complet, pas en congé). */
async function fill(barberId: string, day = DAY) {
  await h.db.insert(appointments).values(
    [
      [10, 13],
      [14, 19],
    ].map(([from, to]) => ({ barberId, startsAt: at(from!, 0, day), endsAt: at(to!, 0, day), status: 'confirme' as const, source: 'barber' as const })),
  );
}

/** Yanis salarié, report activé par le gérant, Karim complet mardi. */
async function setup(opts: Parameters<typeof addColleague>[0] = {}) {
  const yanis = await addColleague(opts);
  await salonReport(true);
  await fill(h.karim.barber.id);
  return yanis;
}

const sami = () => h.client(SAMI, 'Sami');

/** Jusqu'à la liste des jours, pour une coupe. */
async function days(c = sami()) {
  await c.texte('Salut');
  await c.choix('Coupe');
  return c;
}

const mardiRow = (payload: Payload) => {
  const list = payload.interactive as { action: { sections: { rows: { title: string; description?: string }[] }[] } };
  return list.action.sections.flatMap((s) => s.rows).find((r) => r.title === 'Mardi 15 déc.');
};
const linkOf = (payload: Payload) => {
  const interactive = payload.interactive as { type: string; action: { parameters: { url: string; display_text: string } } };
  expect(interactive.type).toBe('cta_url');
  const url = new URL(interactive.action.parameters.url);
  return { digits: url.pathname.slice(1), code: url.searchParams.get('text')!, label: interactive.action.parameters.display_text };
};
/** Les RDV pris par ce client (sur l'un ou l'autre numéro). */
const mine = () => h.appointmentsOf(SAMI);

describe('la liste des jours', () => {
  it('jour complet mais un collègue a de la place : « Karim complet · Yanis dispo », puis ses créneaux et son prix', async () => {
    await setup();
    const c = await days();
    expect(mardiRow(c.last())?.description).toBe('Karim complet · Yanis dispo');

    await c.choix('Mardi 15 déc.');
    expect(c.body()).toContain('Karim est complet mardi 15 déc.');
    expect(c.body()).toContain('Yanis a de la place au salon');
    expect(c.titles()).toEqual(expect.arrayContaining(['10h', 'Toutes les heures', '🔔 Préviens-moi', 'Autre jour']));
    expect(JSON.stringify(c.last())).toContain('Yanis · 22 €');
    expect(await mine()).toHaveLength(0);

    await c.choix('Toutes les heures');
    expect(c.titles()).toEqual(expect.arrayContaining(['10h30', 'Plus tard ▸', '🔔 Préviens-moi', 'Autre jour']));
    expect(c.titles()).not.toContain('◂ Plus tôt');
    await c.choix('Plus tard ▸');
    expect(c.titles()).toContain('◂ Plus tôt');
  });

  it('personne de libre : pas de report', async () => {
    const yanis = await setup();
    await fill(yanis.id);
    const c = await days();
    expect(mardiRow(c.last())).toBeUndefined();
  });

  it('collègue qui ne fait pas la prestation : pas proposé', async () => {
    const yanis = await setup();
    await h.db.update(services).set({ active: false }).where(and(eq(services.barberId, yanis.id), eq(services.name, 'Coupe')));
    expect(mardiRow((await days()).last())).toBeUndefined();
  });

  it.each(['imprevu', 'jour_off'] as const)('collègue en « %s » ce jour-là, même une partie : pas proposé', async (kind) => {
    const yanis = await setup();
    await h.db.insert(timeBlocks).values({ barberId: yanis.id, kind, startsAt: at(17), endsAt: at(19) });
    expect(mardiRow((await days()).last())).toBeUndefined();
  });

  it('barber lui-même en congé : ce n’est pas un jour complet, pas de report', async () => {
    await addColleague();
    await salonReport(true);
    await h.db.insert(timeBlocks).values({ barberId: h.karim.barber.id, kind: 'jour_off', startsAt: at(0), endsAt: at(23) });
    expect(mardiRow((await days()).last())).toBeUndefined();
  });

  it('report coupé (par défaut) : pas de collègue', async () => {
    await addColleague();
    await fill(h.karim.barber.id);
    expect(mardiRow((await days()).last())).toBeUndefined();
  });

  it('deux collègues au maximum, ceux qui ont le créneau le plus tôt', async () => {
    const yanis = await setup();
    const momo = await addColleague({ name: 'Momo' });
    await addColleague({ name: 'Ali' });
    await h.db.insert(appointments).values({ barberId: yanis.id, startsAt: at(10), endsAt: at(12), status: 'confirme', source: 'barber' });
    await h.db.insert(appointments).values({ barberId: momo.id, startsAt: at(10), endsAt: at(11), status: 'confirme', source: 'barber' });
    const c = await days();
    expect(mardiRow(c.last())?.description).toBe('Karim complet · Ali et Momo dispo');
    await c.choix('Mardi 15 déc.');
    expect(JSON.stringify(c.last())).not.toContain('Yanis');
    expect(c.body()).toContain('Ali et Momo ont de la place');
  });

  it('« Préviens-moi » : liste d’attente pour Karim seulement', async () => {
    await setup();
    const c = await days();
    await c.choix('Mardi 15 déc.');
    await c.choix('🔔 Préviens-moi');
    await c.choix('Après-midi');
    const [entry] = await h.db.select().from(waitlistEntries);
    expect(entry?.barberId).toBe(h.karim.barber.id);
  });
});

describe('mode loueur', () => {
  async function loueurs(karim: { send: boolean }, yanis: { receive: boolean }) {
    await setKarim({ status: 'loueur', colleagueReferralEnabled: karim.send });
    await addColleague({ status: 'loueur', ownNumber: YANIS_NUMBER, receive: yanis.receive });
    await salonReport(true); // le réglage du gérant ne compte pas pour un loueur
    await fill(h.karim.barber.id);
    return mardiRow((await days()).last());
  }

  it('A envoie mais B ne reçoit pas : pas de report', async () => {
    expect(await loueurs({ send: true }, { receive: false })).toBeUndefined();
  });
  it('B reçoit mais A n’envoie pas : pas de report, même si le gérant l’a activé', async () => {
    expect(await loueurs({ send: false }, { receive: true })).toBeUndefined();
  });
  it('A envoie et B reçoit : report', async () => {
    expect((await loueurs({ send: true }, { receive: true }))?.description).toBe('Karim complet · Yanis dispo');
  });
  it('loueur sans numéro à lui : pas proposé', async () => {
    await setKarim({ status: 'loueur', colleagueReferralEnabled: true });
    await addColleague({ status: 'loueur', receive: true });
    await fill(h.karim.barber.id);
    expect(mardiRow((await days()).last())).toBeUndefined();
  });
});

describe('même numéro', () => {
  async function toRecap() {
    const c = await days();
    await c.choix('Mardi 15 déc.');
    await c.choix('11h');
    return c;
  }

  it('récap avec le nom et le prix du collègue ; le RDV n’existe qu’au « Oui », marqué « reporté depuis Karim »', async () => {
    const yanis = await setup();
    const c = await toRecap();
    expect(c.body()).toContain('avec Yanis');
    expect(c.body()).toContain('22 €');
    expect(await mine()).toHaveLength(0);

    await c.choix('Oui');
    expect(await mine()).toEqual([
      expect.objectContaining({
        barberId: yanis.id,
        referredFromBarberId: h.karim.barber.id,
        source: 'report_collegue',
        priceCents: 2200,
        startsAt: at(11),
      }),
    ]);
    expect(c.body()).toContain("C'est calé");
    const planning = await loadPlanning(h.db, yanis.id, DAY);
    expect(planning.appts[0]?.referredFromName).toBe('Karim');
  });

  it('compte dans « Envoyés chez un collègue » de Karim, et comme un RDV normal pour Yanis', async () => {
    const yanis = await setup();
    await (await toRecap()).choix('Oui');
    const figures = (id: string) => loadFigures(h.db, { barberIds: [id], period: EVER, lateCancelHours: 3 });
    expect((await figures(h.karim.barber.id)).collegue).toBe(1);
    expect(await figures(yanis.id)).toMatchObject({ rdv: 1, collegue: 0 });
  });

  it('« Modifier » garde le RDV chez Yanis, et « Changer » au récap revient aux jours de Karim', async () => {
    const yanis = await setup();
    const c = await toRecap();
    await c.choix('Changer');
    expect(mardiRow(c.last())?.description).toBe('Karim complet · Yanis dispo');
    await c.choix('Mardi 15 déc.');
    await c.choix('11h');
    await c.choix('Oui');
    await c.texte('Salut');
    await c.choix('Modifier mon RDV');
    await c.choix('Mercredi 16 déc.');
    await c.choix('10h');
    await c.choix('Oui');
    expect(await mine()).toEqual([expect.objectContaining({ barberId: yanis.id, referredFromBarberId: h.karim.barber.id, startsAt: at(10, 0, '2026-12-16') })]);
  });

  it('créneau pris entre la proposition et le « Oui » : rien créé, les créneaux du collègue reviennent', async () => {
    const yanis = await setup();
    const c = await toRecap();
    await h.db.insert(appointments).values({ barberId: yanis.id, startsAt: at(11), endsAt: at(11, 30), status: 'confirme', source: 'barber' });
    await c.choix('Oui');
    expect(await mine()).toHaveLength(0);
    expect(c.body()).toContain("vient d'être pris");
    expect(c.body()).toContain('Yanis a de la place');
  });

  it('report coupé entre la proposition et le « Oui » : rien créé', async () => {
    await setup();
    const c = await toRecap();
    await salonReport(false);
    await c.choix('Oui');
    expect(await mine()).toHaveLength(0);
  });
});

/** Panne du 23/12/2026 : la conversation restait sur le collègue après le RDV. */
describe('après un RDV chez un collègue', () => {
  async function bookAtYanis() {
    const yanis = await setup();
    const c = await days();
    await c.choix('Mardi 15 déc.');
    await c.choix('11h');
    await c.choix('Oui');
    return { yanis, c };
  }
  const removeYanis = async (id: string) => {
    await h.db.update(barbers).set({ active: false }).where(eq(barbers.id, id));
    await salonReport(false);
  };

  it('le message suivant revient chez Karim, et le RDV d’après n’est pas « reporté »', async () => {
    const { c } = await bookAtYanis();
    await c.texte('Salut');
    expect(c.body()).toContain('WhatsApp de Karim');
    await c.choix('Coupe');
    await c.choix('Mercredi 16 déc.');
    await c.choix('10h');
    await c.choix('Oui');
    const second = (await mine()).find((a) => a.startsAt.getTime() === at(10, 0, '2026-12-16').getTime());
    expect(second).toMatchObject({ barberId: h.karim.barber.id, referredFromBarberId: null, source: 'bot' });
  });

  it('collègue retiré ensuite : jamais « les RDV en ligne ne sont pas encore ouverts »', async () => {
    const { yanis, c } = await bookAtYanis();
    await c.texte('Salut');
    await c.choix('Annuler mon RDV');
    await c.choix("Oui, j'annule");
    await removeYanis(yanis.id);
    await c.texte('Salut');
    expect(c.body()).not.toContain('pas encore ouverts');
    expect(c.body()).toContain('WhatsApp de Karim');
    expect(c.titles()).toContain('Coupe');
  });

  it('conversation DÉJÀ bloquée sur un barber retiré (déjà relancée) : le bot répond de nouveau', async () => {
    const yanis = await setup();
    const c = await days();
    await removeYanis(yanis.id);
    await h.db.update(conversations).set({ step: 'menu', nudged: true, barberId: yanis.id, referredFromBarberId: h.karim.barber.id });
    const before = c.sent().length;
    await c.texte('Salut');
    expect(c.sent()).toHaveLength(before + 1);
    expect(c.body()).toContain('WhatsApp de Karim');
    expect(c.titles()).toContain('Coupe');
  });
});

describe('numéros différents : lien wa.me et code', () => {
  const samiAtYanis = () => h.client(SAMI, 'Sami', YANIS_NUMBER);

  async function toLink() {
    const yanis = await setup({ ownNumber: YANIS_NUMBER });
    const c = await days();
    await c.choix('Mardi 15 déc.');
    await c.choix('11h');
    return { yanis, ...linkOf(c.last()) };
  }

  it('bouton vers le numéro de Yanis avec un code ; rien chez Yanis tant que le client n’a pas écrit', async () => {
    const link = await toLink();
    expect(link.digits).toBe('33700000099');
    expect(link.code).toMatch(/^RDV-[2-9A-Z]{4}$/);
    expect(link.label).toBe('Écrire à Yanis');
    expect(sami().body()).toContain('30 min');
    expect(await mine()).toHaveLength(0);
    expect(await h.db.select().from(clients).where(eq(clients.waId, SAMI))).toHaveLength(1);
  });

  it('code valide : le bot de Yanis va droit au récap ; « Oui » crée le RDV', async () => {
    const { yanis, code } = await toLink();
    const there = samiAtYanis();
    await there.texte(code);
    expect(there.body()).toContain('Ici le WhatsApp de Yanis');
    expect(there.body()).toContain('avec Yanis');
    expect(there.titles()).toEqual(['Oui', 'Changer']);
    expect(await mine()).toHaveLength(0);

    await there.choix('Oui');
    expect(await mine()).toEqual([
      expect.objectContaining({ barberId: yanis.id, referredFromBarberId: h.karim.barber.id, source: 'report_collegue', startsAt: at(11) }),
    ]);
  });

  it('code expiré (30 min) : « plus valable », pas de récap', async () => {
    const { code } = await toLink();
    h.setNow(new Date(h.now.getTime() + 31 * 60_000));
    const there = samiAtYanis();
    await there.texte(code);
    expect(there.body()).toContain("n'est plus valable");
    expect(there.titles()).not.toContain('Oui');
  });

  it('code déjà utilisé : refusé la 2e fois, même pour un autre', async () => {
    const { code } = await toLink();
    await samiAtYanis().texte(code);
    const other = h.client('33700000002', 'Momo', YANIS_NUMBER);
    await other.texte(code);
    expect(other.body()).toContain("n'est plus valable");
  });

  it('code envoyé au mauvais numéro : refusé, et toujours utilisable chez Yanis', async () => {
    const { code } = await toLink();
    await sami().texte(code);
    expect(sami().body()).toContain("n'est plus valable");
    const [row] = await h.db.select().from(referralCodes);
    expect(row?.usedAt).toBeNull();
  });

  it('créneau pris entre le lien et le code : les créneaux de Yanis ce jour-là', async () => {
    const { yanis, code } = await toLink();
    await h.db.insert(appointments).values({ barberId: yanis.id, startsAt: at(11), endsAt: at(11, 30), status: 'confirme', source: 'barber' });
    const there = samiAtYanis();
    await there.texte(code);
    expect(there.body()).toContain("vient d'être pris");
    expect(there.titles()).not.toContain('11h');
    expect(await mine()).toHaveLength(0);
  });

  it('créneau pris entre le récap et le « Oui » : rien créé', async () => {
    const { yanis, code } = await toLink();
    const there = samiAtYanis();
    await there.texte(code);
    await h.db.insert(appointments).values({ barberId: yanis.id, startsAt: at(11), endsAt: at(11, 30), status: 'confirme', source: 'barber' });
    await there.choix('Oui');
    expect(await mine()).toHaveLength(0);
    expect(there.body()).toContain("vient d'être pris");
  });
});
