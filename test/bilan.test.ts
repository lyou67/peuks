/**
 * Bilan du dimanche (étape 5) : bornes de la semaine et changement d'heure, calcul de chaque
 * chiffre, qui reçoit quoi (mode loueur compris), semaine vide, envoi par la file de tâches.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAttendance } from '../src/agenda/day.js';
import { loadSalonCosts } from '../src/costs/costs.js';
import { simulateSummary } from '../src/whatsapp/simulate-actions.js';
import { checkSummarySettings, updateSummarySettings } from '../src/agenda/settings.js';
import { recordManagerInbound } from '../src/whatsapp/contacts.js';
import { parisDateTime } from '../src/agenda/time.js';
import {
  appointments,
  barbers,
  clients,
  managerWindows,
  outboundMessages,
  salons,
  timeBlocks,
  whatsappNumbers,
  workingHours,
} from '../src/db/schema.js';
import { loadFigures, NO_FIGURES } from '../src/summary/figures.js';
import { buildSummaryMessages, planDueSummaries, planSummaryTick, SUMMARY_JOB, SUMMARY_TICK_JOB } from '../src/summary/job.js';
import { currentSunday, dueSunday, periodEndingOn } from '../src/summary/period.js';
import { bilan } from '../src/messages/fr.js';
import { freeContent } from '../src/whatsapp/templates.js';
import { createHarness, type Harness } from './harness.js';

const DIM = '2026-12-20';
const PERIOD = periodEndingOn(DIM);
/** Instant « jour de décembre 2026, heure de Paris ». */
const at = (day: number, h: number, m = 0) => parisDateTime(`2026-12-${String(day).padStart(2, '0')}`, h * 60 + m);
const iso = (d: Date) => d.toISOString();

describe('bornes de la semaine', () => {
  it('du dimanche 20h au dimanche 20h, heure de Paris', () => {
    expect(iso(PERIOD.from)).toBe('2026-12-13T19:00:00.000Z');
    expect(iso(PERIOD.to)).toBe('2026-12-20T19:00:00.000Z');
  });

  it('passage à l’heure d’été : la semaine dure 167 h', () => {
    const p = periodEndingOn('2027-03-28');
    expect(iso(p.from)).toBe('2027-03-21T19:00:00.000Z');
    expect(iso(p.to)).toBe('2027-03-28T18:00:00.000Z');
    expect((p.to.getTime() - p.from.getTime()) / 3_600_000).toBe(167);
  });

  it('passage à l’heure d’hiver : la semaine dure 169 h', () => {
    const p = periodEndingOn('2026-10-25');
    expect(iso(p.from)).toBe('2026-10-18T18:00:00.000Z');
    expect(iso(p.to)).toBe('2026-10-25T19:00:00.000Z');
    expect((p.to.getTime() - p.from.getTime()) / 3_600_000).toBe(169);
  });

  it('les semaines se touchent, sur toute une année', () => {
    let sunday = '2026-12-20';
    for (let i = 0; i < 53; i++) {
      const next = new Date(Date.parse(`${sunday}T12:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
      expect(periodEndingOn(next).from).toEqual(periodEndingOn(sunday).to);
      sunday = next;
    }
  });

  it('semaine en cours : elle change le dimanche à 20h pile', () => {
    expect(currentSunday(at(20, 19, 59))).toBe(DIM);
    expect(currentSunday(at(20, 20))).toBe('2026-12-27');
    expect(currentSunday(at(16, 12))).toBe(DIM);
  });

  it.each([
    ['samedi', at(19, 20), '20:00', null],
    ['dimanche 19h59', at(20, 19, 59), '20:00', null],
    ['dimanche 20h', at(20, 20), '20:00', DIM],
    ['dimanche 20h, salon réglé sur 21h30', at(20, 20), '21:30:00', null],
    ['dimanche 21h30, salon réglé sur 21h30', at(20, 21, 30), '21:30:00', DIM],
    ['lundi 10h59, rattrapage après une panne', at(21, 10, 59), '20:00', DIM],
    ['lundi 11h, trop tard', at(21, 11), '20:00', null],
  ])('envoi : %s → %s', (_label, now, time, expected) => {
    expect(dueSunday(now, time)).toBe(expected);
  });

  it('textes de la période', () => {
    expect(bilan.periode('2026-12-13', '2026-12-20')).toBe('du 13 au 20 déc.');
    expect(bilan.periode('2026-12-27', '2027-01-03')).toBe('du 27 déc. au 3 janv.');
  });
});

let h: Harness;
let salonId: string;
let karim: string;
let karimNumber: string;
let seq: number;

beforeEach(async () => {
  h = await createHarness();
  salonId = h.karim.salon.id;
  karim = h.karim.barber.id;
  karimNumber = h.karim.number.id;
  seq = 0;
});
afterEach(async () => {
  await h.close();
});

async function addBarber(firstName: string, status: 'salarie' | 'apprenti' | 'loueur', phone: string | null = null) {
  const [b] = await h.db.insert(barbers).values({ salonId, firstName, status, personalPhone: phone }).returning();
  const [n] = await h.db
    .insert(whatsappNumbers)
    .values({ phoneNumberId: `num-${firstName}`, displayPhoneNumber: `+33 ${firstName}`, barberId: b!.id, kind: 'test' })
    .returning();
  return { id: b!.id, numberId: n!.id };
}

async function addClient(numberId = karimNumber) {
  const [c] = await h.db.insert(clients).values({ whatsappNumberId: numberId, waId: `3370000${String(++seq).padStart(4, '0')}` }).returning();
  return c!.id;
}

type ApptValues = Partial<typeof appointments.$inferInsert>;
/** Un RDV de 30 min. Par défaut : pris par le bot chez Karim le mardi 15, pour le mardi 15 à 14h. */
async function rdv(values: ApptValues = {}) {
  const startsAt = values.startsAt ?? at(15, 14 + (seq % 4));
  const [a] = await h.db
    .insert(appointments)
    .values({
      barberId: karim,
      clientId: await addClient(),
      status: 'confirme',
      source: 'bot',
      createdAt: at(15, 9),
      endsAt: new Date(startsAt.getTime() + 30 * 60_000),
      ...values,
      startsAt,
    })
    .returning();
  return a!;
}

const figures = (ids = [karim]) => loadFigures(h.db, { barberIds: ids, period: PERIOD, lateCancelHours: 3 });
const slot = (i: number) => new Date(at(15, 10).getTime() + i * 45 * 60_000);

describe('calcul de chaque chiffre', () => {
  it('rien en base : tout à zéro', async () => {
    expect(await figures()).toEqual(NO_FIGURES);
  });

  it('RDV pris : les trois sources de Peuks, pas ceux du barber, bornes comprises', async () => {
    await rdv({ startsAt: slot(0) });
    await rdv({ startsAt: slot(1), source: 'report_collegue' });
    await rdv({ startsAt: slot(2), source: 'barber' });
    await rdv({ startsAt: slot(3), createdAt: PERIOD.from });
    await rdv({ startsAt: slot(4), createdAt: new Date(PERIOD.from.getTime() - 1) });
    await rdv({ startsAt: slot(5), createdAt: PERIOD.to });
    expect((await figures()).rdv).toBe(3);
  });

  it('RDV pris : un RDV annulé depuis a quand même été pris', async () => {
    await rdv({ status: 'annule', cancelledBy: 'barber', cancelledAt: at(16, 9) });
    expect((await figures()).rdv).toBe(1);
  });

  it('dimanche 22h : compté dans la semaine suivante, pas perdu', async () => {
    await rdv({ createdAt: at(20, 22), startsAt: at(22, 14) });
    expect((await figures()).rdv).toBe(0);
    const next = await loadFigures(h.db, { barberIds: [karim], period: periodEndingOn('2026-12-27'), lateCancelHours: 3 });
    expect(next.rdv).toBe(1);
  });

  it('annulations à l’avance : par le client, 3 h ou plus avant, dans la semaine', async () => {
    const start = at(17, 15);
    const cancel = (cancelledAt: Date, cancelledBy: 'client' | 'barber' | 'systeme') =>
      rdv({ startsAt: start, status: 'annule', cancelledBy, cancelledAt, source: 'barber' });
    await cancel(at(16, 10), 'client'); // la veille
    await cancel(at(17, 12), 'client'); // 3 h pile
    await cancel(at(17, 12, 1), 'client'); // 2h59 : tardive
    await cancel(at(16, 10), 'barber'); // imprévu
    await cancel(at(16, 10), 'systeme'); // place libérée à 10h
    await cancel(at(13, 19), 'client'); // semaine d'avant
    expect((await figures()).annulations).toBe(2);
  });

  it('places re-remplies : nombre et euros, sans celles réannulées ni les RDV normaux', async () => {
    await rdv({ startsAt: slot(0), source: 'liste_attente', priceCents: 2000 });
    await rdv({ startsAt: slot(1), source: 'liste_attente', priceCents: 2500, status: 'honore' });
    await rdv({ startsAt: slot(2), source: 'liste_attente', priceCents: 1500, status: 'annule', cancelledBy: 'client', cancelledAt: at(15, 9, 30) });
    await rdv({ startsAt: slot(3), priceCents: 3000 });
    await rdv({ startsAt: slot(4), source: 'liste_attente', priceCents: 9000, createdAt: at(8, 9) });
    expect(await figures()).toMatchObject({ places: 2, placesCents: 4500 });
    expect(bilan.places(3, 6000)).toBe('3 (60 €)');
    expect(bilan.places(0, 0)).toBe('0');
  });

  it('envoyés chez un collègue : les RDV « reportés depuis » ce barber, un client compté une fois', async () => {
    const yanis = await addBarber('Yanis', 'salarie');
    const sami = await addClient();
    const from = { referredFromBarberId: karim };
    await rdv({ startsAt: slot(0), barberId: yanis.id, clientId: sami, source: 'report_collegue', ...from });
    await rdv({ startsAt: slot(1), barberId: yanis.id, clientId: sami, source: 'liste_attente', ...from }); // même client : 1
    await rdv({ startsAt: slot(2), barberId: yanis.id, source: 'report_collegue', ...from }); // autre client
    await rdv({ startsAt: slot(3), barberId: karim, source: 'liste_attente' }); // chez Karim : non
    await rdv({ startsAt: slot(4), barberId: yanis.id, source: 'bot' }); // venu chez Yanis de lui-même : non
    await rdv({ startsAt: slot(5), barberId: yanis.id, source: 'report_collegue', createdAt: at(8, 9), ...from }); // semaine d'avant
    expect((await figures()).collegue).toBe(2);
    expect((await figures([yanis.id])).collegue).toBe(0);
    expect((await figures([yanis.id])).rdv).toBeGreaterThan(0); // un RDV normal pour le collègue
  });

  it('prévenus d’un retard : RDV distincts, seulement les alertes parties', async () => {
    const a = await rdv({ startsAt: slot(0) });
    const b = await rdv({ startsAt: slot(1) });
    const c = await rdv({ startsAt: slot(2) });
    const d = await rdv({ startsAt: slot(3) });
    const msg = (appointmentId: string, messageKey: string, status: 'sent' | 'read' | 'failed', createdAt = at(15, 12)) => ({
      whatsappNumberId: karimNumber,
      appointmentId,
      category: 'utility' as const,
      type: 'text' as const,
      purpose: 'alerte_retard' as const,
      messageKey,
      status,
      createdAt,
    });
    await h.db.insert(outboundMessages).values([
      msg(a.id, 'alerte_retard', 'sent'),
      msg(a.id, 'peuks_alerte_retard', 'read'), // 2e alerte, même RDV
      msg(b.id, 'peuks_alerte_retard', 'read'),
      msg(c.id, 'alerte_retard', 'failed'),
      msg(c.id, 'retard_plus_tot', 'sent'),
      msg(d.id, 'alerte_retard', 'sent', at(12, 12)), // semaine d'avant
    ]);
    expect((await figures()).retards).toBe(2);
  });

  it('lapins : à la date du clic, même si le RDV était avant 20h et le clic après', async () => {
    const a = await rdv({ startsAt: at(19, 18) });
    const b = await rdv({ startsAt: at(20, 15) });
    expect(await setAttendance(h.db, { barberId: karim, appointmentId: a.id, outcome: 'lapin', now: at(19, 19) })).toBe('ok');
    expect(await setAttendance(h.db, { barberId: karim, appointmentId: b.id, outcome: 'lapin', now: at(20, 21) })).toBe('ok');
    expect((await figures()).lapins).toBe(1);
    const next = await loadFigures(h.db, { barberIds: [karim], period: periodEndingOn('2026-12-27'), lateCancelHours: 3 });
    expect(next.lapins).toBe(1);
  });

  it('lapins : corrigé en « venu », il ne compte plus ; sans date de clic, on prend l’heure du RDV', async () => {
    const a = await rdv({ startsAt: at(16, 11) });
    await setAttendance(h.db, { barberId: karim, appointmentId: a.id, outcome: 'lapin', now: at(16, 12) });
    await setAttendance(h.db, { barberId: karim, appointmentId: a.id, outcome: 'honore', now: at(16, 13) });
    expect((await figures()).lapins).toBe(0);
    await rdv({ startsAt: at(17, 11), status: 'lapin' });
    expect((await figures()).lapins).toBe(1);
  });
});

const PERSO_KARIM = '33611110001';
const PERSO_YANIS = '33611110002';
const PERSO_GERANT = '33611110009';

const messages = () => buildSummaryMessages(h.db, { salonId, period: PERIOD, lateCancelHours: 3 });
const setManager = (phone: string | null) => h.db.update(salons).set({ managerPhone: phone }).where(eq(salons.id, salonId));
const setPhone = (id: string, phone: string | null) => h.db.update(barbers).set({ personalPhone: phone }).where(eq(barbers.id, id));

describe('qui reçoit quoi', () => {
  it('un salarié : ses chiffres, au format court', async () => {
    await setPhone(karim, PERSO_KARIM);
    await rdv({ startsAt: slot(0) });
    await rdv({ startsAt: slot(1), source: 'liste_attente', priceCents: 6000 });
    const [m, ...rest] = await messages();
    expect(rest).toEqual([]);
    expect(m!.to).toEqual({ kind: 'barber', barberId: karim, waId: PERSO_KARIM });
    expect(freeContent(m!.template)).toEqual({
      type: 'text',
      body: [
        'Ta semaine (du 13 au 20 déc.) :',
        '• RDV pris : 2',
        "• Annulations à l'avance : 0",
        '• Places re-remplies : 1 (60 €)',
        '• Envoyés chez un collègue : 0',
        "• Prévenus d'un retard : 0",
        '• Lapins : 0',
        'Bon dimanche !',
      ].join('\n'),
    });
  });

  it('gérant qui ne coupe pas : le total de ses salariés et apprentis', async () => {
    const yanis = await addBarber('Yanis', 'apprenti', PERSO_YANIS);
    await setPhone(karim, PERSO_KARIM);
    await setManager(PERSO_GERANT);
    await rdv({ startsAt: slot(0) });
    await rdv({ startsAt: slot(1) });
    await rdv({ startsAt: slot(2), barberId: yanis.id, clientId: await addClient(yanis.numberId) });
    const all = await messages();
    expect(all).toHaveLength(3);
    const gerant = all.find((m) => m.to.waId === PERSO_GERANT)!;
    expect(gerant.to.kind).toBe('gerant');
    expect(gerant.template.def.name).toBe('peuks_bilan_semaine');
    expect(gerant.template.params.rdv).toBe('3');
    expect(all.find((m) => m.to.waId === PERSO_YANIS)!.template.params.rdv).toBe('1');
  });

  it('gérant qui est aussi barber : UN message, le total puis « Toi : X RDV, Y lapins »', async () => {
    const yanis = await addBarber('Yanis', 'salarie', PERSO_YANIS);
    await setPhone(karim, PERSO_GERANT);
    await setManager(PERSO_GERANT);
    await rdv({ startsAt: slot(0) });
    await rdv({ startsAt: slot(1), status: 'lapin', noShowAt: at(15, 12) });
    await rdv({ startsAt: slot(2), barberId: yanis.id, clientId: await addClient(yanis.numberId) });
    const mine = (await messages()).filter((m) => m.to.waId === PERSO_GERANT);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.to).toEqual({ kind: 'barber', barberId: karim, waId: PERSO_GERANT });
    const text = freeContent(mine[0]!.template);
    expect(text).toMatchObject({ type: 'text' });
    expect((text as { body: string }).body).toContain("• RDV pris : 3");
    expect((text as { body: string }).body).toMatch(/• Lapins : 1\nToi : 2 RDV, 1 lapin\nBon dimanche !$/);
  });

  it('gérant barber sans RDV cette semaine, mais son équipe si : sa ligne est à zéro', async () => {
    const yanis = await addBarber('Yanis', 'salarie');
    await setPhone(karim, PERSO_GERANT);
    await setManager(PERSO_GERANT);
    await rdv({ barberId: yanis.id, clientId: await addClient(yanis.numberId) });
    const [m] = await messages();
    expect(m!.template.params.toi).toBe('0 RDV, 0 lapin');
  });

  it('gérant qui est toute l’équipe : son bilan de barber, sans ligne « Toi »', async () => {
    await setPhone(karim, PERSO_GERANT);
    await setManager(PERSO_GERANT);
    await rdv();
    const all = await messages();
    expect(all.map((m) => m.template.def.name)).toEqual(['peuks_bilan_semaine']);
  });

  it('pas de numéro de gérant : rien pour lui ; barber sans numéro ou désactivé : rien pour lui', async () => {
    await rdv();
    expect(await messages()).toEqual([]);
    await h.db.update(barbers).set({ personalPhone: PERSO_KARIM, active: false }).where(eq(barbers.id, karim));
    expect(await messages()).toEqual([]);
  });
});

describe('mode loueur', () => {
  let yanis: { id: string; numberId: string };

  beforeEach(async () => {
    yanis = await addBarber('Yanis', 'loueur', PERSO_YANIS);
    await setManager(PERSO_GERANT);
    // Yanis ouvre le mardi de 10h à 18h : 8 h. Il a 2 h de RDV → 25 %.
    await h.db.insert(workingHours).values({ barberId: yanis.id, weekday: 2, startTime: '10:00', endTime: '18:00' });
    await rdv({ barberId: yanis.id, clientId: await addClient(yanis.numberId), startsAt: at(15, 10), endsAt: at(15, 11), priceCents: 7700, source: 'liste_attente' });
    await rdv({ barberId: yanis.id, clientId: await addClient(yanis.numberId), startsAt: at(15, 14), endsAt: at(15, 15), status: 'honore' });
    await rdv({ barberId: yanis.id, clientId: await addClient(yanis.numberId), startsAt: at(15, 16), endsAt: at(15, 17), status: 'lapin', noShowAt: at(15, 17) });
    await rdv({ barberId: yanis.id, clientId: await addClient(yanis.numberId), startsAt: at(15, 17), endsAt: at(15, 18), status: 'annule', cancelledBy: 'client', cancelledAt: at(14, 9) });
  });

  it('le loueur reçoit ses propres chiffres', async () => {
    const own = (await messages()).find((m) => m.to.waId === PERSO_YANIS)!;
    expect(own.template.params).toMatchObject({ rdv: '4', annulations: '1', places: '1 (77 €)', lapins: '1' });
  });

  it('le gérant ne reçoit QUE son occupation : aucun chiffre du loueur, aucun euro', async () => {
    const toManager = (await messages()).filter((m) => m.to.waId === PERSO_GERANT);
    expect(toManager).toHaveLength(1);
    expect(toManager[0]!.template.def.name).toBe('peuks_bilan_fauteuils');
    expect(toManager[0]!.template.params).toEqual({ periode: 'du 13 au 20 déc.', fauteuils: 'Yanis 25 %' });
  });

  it('le total de l’équipe n’inclut pas le loueur, et l’occupation part à part', async () => {
    await rdv({ startsAt: at(16, 10) });
    const toManager = (await messages()).filter((m) => m.to.waId === PERSO_GERANT);
    expect(toManager.map((m) => m.template.def.name)).toEqual(['peuks_bilan_semaine', 'peuks_bilan_fauteuils']);
    expect(toManager[0]!.template.params).toMatchObject({ rdv: '1', annulations: '0', places: '0', lapins: '0' });
  });

  it('gérant qui est aussi barber : le total + « Toi » en un message, l’occupation reste à part', async () => {
    const ali = await addBarber('Ali', 'salarie');
    await setPhone(karim, PERSO_GERANT);
    await rdv({ startsAt: at(16, 10) });
    await rdv({ startsAt: at(16, 11), barberId: ali.id, clientId: await addClient(ali.numberId) });
    const toManager = (await messages()).filter((m) => m.to.waId === PERSO_GERANT);
    expect(toManager.map((m) => m.template.def.name)).toEqual(['peuks_bilan_gerant', 'peuks_bilan_fauteuils']);
  });

  it('occupation : blocages déduits de l’ouverture', async () => {
    await h.db.insert(timeBlocks).values({ barberId: yanis.id, kind: 'bloque', startsAt: at(15, 12), endsAt: at(15, 14) });
    const m = (await messages()).find((x) => x.to.waId === PERSO_GERANT)!;
    expect(m.template.params.fauteuils).toBe('Yanis 33 %');
  });

  it('occupation : seule la partie de la semaine avant dimanche 20h compte', async () => {
    await h.db.insert(workingHours).values({ barberId: yanis.id, weekday: 7, startTime: '18:00', endTime: '22:00' });
    // 8 h le mardi + dimanche 20 de 18h à 20h (le dimanche 13 est avant 20h : hors période) = 10 h.
    const m = (await messages()).find((x) => x.to.waId === PERSO_GERANT)!;
    expect(m.template.params.fauteuils).toBe('Yanis 17 %');
  });

  it('aucun RDV tenu sur les fauteuils : pas de message d’occupation', async () => {
    await h.db.update(appointments).set({ status: 'annule' }).where(eq(appointments.barberId, yanis.id));
    expect((await messages()).filter((m) => m.to.waId === PERSO_GERANT)).toEqual([]);
  });
});

describe('semaine vide', () => {
  it('aucune activité : aucun message, ni au barber, ni au gérant', async () => {
    await setPhone(karim, PERSO_KARIM);
    await addBarber('Yanis', 'loueur', PERSO_YANIS);
    await setManager(PERSO_GERANT);
    expect(await messages()).toEqual([]);
  });

  it('activité de la semaine d’avant seulement : aucun message', async () => {
    await setPhone(karim, PERSO_KARIM);
    await rdv({ createdAt: at(9, 9), startsAt: at(9, 14) });
    expect(await messages()).toEqual([]);
  });
});

describe('envoi par la file de tâches', () => {
  const toKarim = () => h.meta.sent.filter((s) => s.payload.to === PERSO_KARIM).map((s) => s.payload);

  beforeEach(async () => {
    await setPhone(karim, PERSO_KARIM);
    await rdv();
  });

  /** Fait passer la tâche périodique à cette heure. */
  async function passage(now: Date) {
    await planSummaryTick(h.db, new Date(now.getTime() - 10 * 60_000));
    await h.at(now);
  }

  it('rien avant dimanche 20h', async () => {
    await passage(at(20, 19, 50));
    expect(toKarim()).toEqual([]);
  });

  it('dimanche 20h, fenêtre fermée : le modèle utility part', async () => {
    await passage(at(20, 20));
    expect(toKarim()).toHaveLength(1);
    expect(toKarim()[0]).toMatchObject({ type: 'template', template: { name: 'peuks_bilan_semaine' } });
  });

  it('fenêtre ouverte : message libre', async () => {
    h.setNow(at(20, 15));
    await h.client(PERSO_KARIM, 'Karim').texte('ok');
    await passage(at(20, 20));
    expect(toKarim()).toHaveLength(1);
    expect(toKarim()[0]).toMatchObject({ type: 'text' });
  });

  it('une seule fois, même aux passages suivants', async () => {
    await passage(at(20, 20));
    await passage(at(20, 20, 30));
    await passage(at(21, 9));
    expect(toKarim()).toHaveLength(1);
    expect(await h.jobsOf(SUMMARY_JOB)).toHaveLength(1);
  });

  it('heure réglée par le salon', async () => {
    await h.db.update(salons).set({ summaryTime: '21:30' }).where(eq(salons.id, salonId));
    await passage(at(20, 20));
    expect(toKarim()).toEqual([]);
    await passage(at(20, 21, 30));
    expect(toKarim()).toHaveLength(1);
  });

  it('la base refuse une heure avant 20h', async () => {
    await expect(h.db.update(salons).set({ summaryTime: '18:00' })).rejects.toThrow();
  });

  it('refus de Meta : la tâche réessaie et le bilan part une seule fois', async () => {
    h.meta.failNextSend();
    await passage(at(20, 20));
    expect(toKarim()).toEqual([]);
    await h.at(at(20, 20, 2));
    expect(toKarim()).toHaveLength(1);
  });

  it('le passage se replanifie 10 min plus tard', async () => {
    await passage(at(20, 20));
    const planned = (await h.jobsOf(SUMMARY_TICK_JOB)).filter((j) => j.status === 'a_faire');
    expect(planned.map((j) => j.runAt)).toEqual([at(20, 20, 10)]);
  });

  it('une tâche par salon et par semaine', async () => {
    expect(await planDueSummaries(h.db, at(20, 20))).toBe(1);
    expect(await planDueSummaries(h.db, at(20, 20, 10))).toBe(0);
  });
});

describe('le numéro du gérant', () => {
  beforeEach(async () => {
    await setManager(PERSO_GERANT);
    await rdv();
  });

  it('il écrit « merci » : pas de menu, pas de fiche client, sa fenêtre de 24 h est notée', async () => {
    h.setNow(at(20, 15));
    await h.client(PERSO_GERANT, 'Gérant').texte('merci');
    expect(h.meta.sent).toEqual([]);
    expect(await h.db.select().from(clients).where(eq(clients.waId, PERSO_GERANT))).toEqual([]);
    expect(await h.db.select().from(managerWindows)).toMatchObject([{ whatsappNumberId: karimNumber, salonId }]);
  });

  it('fenêtre ouverte : son bilan part en message libre ; fermée : en modèle', async () => {
    await planSummaryTick(h.db, at(20, 19, 50));
    await h.at(at(20, 20));
    expect(h.meta.sent.map((s) => s.payload)).toMatchObject([{ to: PERSO_GERANT, type: 'template' }]);

    h.setNow(at(27, 15));
    await rdv({ createdAt: at(22, 9), startsAt: at(22, 14) });
    await h.client(PERSO_GERANT, 'Gérant').texte('merci');
    await planSummaryTick(h.db, at(27, 19, 50));
    await h.at(at(27, 20));
    expect(h.meta.sent.at(-1)!.payload).toMatchObject({ to: PERSO_GERANT, type: 'text' });
  });
});

describe('réglages du gérant', () => {
  it.each([
    [{ heure: '20:00', gerant: '06 12 34 56 78' }, { summaryTime: '20:00', managerPhone: '33612345678' }],
    [{ heure: '23:30', gerant: '' }, { summaryTime: '23:30', managerPhone: null }],
  ])('%j accepté', (form, expected) => {
    expect(checkSummarySettings(form)).toEqual({ ok: true, value: expected });
  });

  it.each([{ heure: '19:59' }, { heure: '23:31' }, { heure: '' }, { heure: '20:00', gerant: 'abc' }])('%j refusé', (form) => {
    expect(checkSummarySettings(form).ok).toBe(false);
  });

  it('changer de numéro efface la fenêtre de 24 h de l’ancien ; changer l’heure non', async () => {
    await setManager(PERSO_GERANT);
    await recordManagerInbound(h.db, { whatsappNumberId: karimNumber, salonId, at: at(20, 15) });
    await updateSummarySettings(h.db, salonId, { summaryTime: '21:00', managerPhone: PERSO_GERANT });
    expect(await h.db.select().from(managerWindows)).toHaveLength(1);
    await updateSummarySettings(h.db, salonId, { summaryTime: '21:00', managerPhone: '33699999999' });
    expect(await h.db.select().from(managerWindows)).toEqual([]);
  });
});

describe('npm run simulate -- bilan', () => {
  it('envoie le bilan de la semaine en cours, sans bloquer le vrai bilan de dimanche', async () => {
    await setPhone(karim, PERSO_KARIM);
    await rdv();
    h.setNow(at(16, 12));
    const text = await simulateSummary(h.db, { phoneNumberId: h.karim.number.phoneNumberId, now: h.now });
    expect(text).toContain('• RDV pris : 1');
    await h.run();
    expect(h.meta.sent.filter((s) => s.payload.to === PERSO_KARIM)).toHaveLength(1);
    await planSummaryTick(h.db, at(20, 19, 50));
    await h.at(at(20, 20));
    expect(h.meta.sent.filter((s) => s.payload.to === PERSO_KARIM)).toHaveLength(2);
  });

  it('semaine vide : le dit, ne planifie rien', async () => {
    const text = await simulateSummary(h.db, { phoneNumberId: h.karim.number.phoneNumberId, now: at(16, 12) });
    expect(text).toContain('Aucun bilan à envoyer');
    expect(await h.jobsOf(SUMMARY_JOB)).toEqual([]);
  });
});

describe('npm run couts : la semaine par salon', () => {
  it('compte les messages de la semaine sur le salon du numéro, au tarif de Meta', async () => {
    const msg = (createdAt: Date, pricingType: string) => ({
      whatsappNumberId: karimNumber,
      category: 'utility' as const,
      type: 'template' as const,
      messageKey: 'x',
      status: 'delivered' as const,
      pricingType,
      pricingCategory: 'utility',
      createdAt,
    });
    await h.db.insert(outboundMessages).values([msg(at(15, 10), 'regular'), msg(at(16, 10), 'free_customer_service'), msg(at(20, 20), 'regular'), msg(at(12, 10), 'regular')]);
    const bySalon = await loadSalonCosts(h.db, PERIOD, { utility: 30_000 });
    expect([...bySalon.values()]).toMatchObject([{ messages: 2, payants: 1, gratuits: 1, costMicros: 30_000 }]);
  });
});
