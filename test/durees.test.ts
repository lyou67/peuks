/**
 * Durées : suppléments, durée d'un client (−5 / +5), « Fini » et durées proposées au barber.
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  adjustClientDuration,
  answerProposal,
  finishAppointment,
  listProposals,
  measuredDuration,
  median,
  proposeForClient,
  proposeForService,
} from '../src/agenda/durations.js';
import { pressDelay } from '../src/agenda/delays.js';
import { addManualAppointment, moveByBarber } from '../src/agenda/manual.js';
import { saveSupplement } from '../src/agenda/settings.js';
import { candidatesFor } from '../src/agenda/team.js';
import { parisDateTime } from '../src/agenda/time.js';
import { appointments, clientDurations, clients, services, supplements } from '../src/db/schema.js';
import { eraseClient } from '../src/privacy/erase.js';
import { createAccessLink } from '../src/web/access.js';
import { createHarness } from './harness.js';

const SECRET = 'une-cle-de-session-de-test-assez-longue-pour-passer';
/** Mardi 15 décembre 2026. */
const DAY = '2026-12-15';
const at = (clock: string, day = DAY) => {
  const [h, m] = clock.split(':').map(Number);
  return parisDateTime(day, h! * 60 + m!);
};
const minutes = (a: { startsAt: Date; endsAt: Date }) => (a.endsAt.getTime() - a.startsAt.getTime()) / 60_000;

let h: Awaited<ReturnType<typeof createHarness>>;
let barberId: string;
let coupe: typeof services.$inferSelect;

beforeEach(async () => {
  h = await createHarness({ sessionSecret: SECRET, publicBaseUrl: 'https://fade.test' });
  barberId = h.karim.barber.id;
  [coupe] = (await h.db.select().from(services).where(and(eq(services.barberId, barberId), eq(services.name, 'Coupe')))) as [typeof services.$inferSelect];
});

afterEach(async () => {
  await h.app.close();
});

async function newClient(waId: string, firstName = 'Sami') {
  const [c] = await h.db.insert(clients).values({ whatsappNumberId: h.karim.number.id, waId, firstName }).returning();
  return c!.id;
}

async function appt(clientId: string | null, start: Date, length = 30, extra: Partial<typeof appointments.$inferInsert> = {}) {
  const [a] = await h.db
    .insert(appointments)
    .values({
      barberId,
      clientId,
      serviceId: coupe.id,
      startsAt: start,
      endsAt: new Date(start.getTime() + length * 60_000),
      priceCents: 2000,
      status: 'confirme',
      ...extra,
    })
    .returning();
  return a!;
}

const row = async (id: string) => (await h.db.select().from(appointments).where(eq(appointments.id, id)))[0]!;

/** « Fini » à cette heure : la durée retenue. */
async function finish(id: string, now: Date) {
  const done = await finishAppointment(h.db, { barberId, appointmentId: id, now });
  expect(done).not.toBeNull();
  return done!.measured;
}

/** Trois coupes de `length` minutes réelles, un jour chacune. */
async function threeMeasures(clientId: string, length: number) {
  for (const day of ['2026-12-15', '2026-12-18', '2026-12-19']) {
    const a = await appt(clientId, at('10:00', day));
    expect(await finish(a.id, new Date(a.startsAt.getTime() + length * 60_000))).toBe(length);
  }
}

describe('calculs', () => {
  const ctx = {
    startsAt: at('14:00'),
    endsAt: at('14:30'),
    finishedAt: at('14:35'),
    previousFinishedAt: null,
    clientReportedLate: false,
    startUnknown: false,
    movedSameDay: false,
  };

  it('le début compté est le plus tardif entre l’heure prévue et le « Fini » précédent', () => {
    expect(measuredDuration(ctx)).toBe(35);
    expect(measuredDuration({ ...ctx, previousFinishedAt: at('13:50') })).toBe(35);
    expect(measuredDuration({ ...ctx, previousFinishedAt: at('14:10') })).toBe(25);
  });

  it('pas de mesure : retard du client, début inconnu, RDV déplacé le jour même, moins de la moitié ou plus du double', () => {
    expect(measuredDuration({ ...ctx, clientReportedLate: true })).toBeNull();
    expect(measuredDuration({ ...ctx, startUnknown: true })).toBeNull();
    expect(measuredDuration({ ...ctx, movedSameDay: true })).toBeNull();
    expect(measuredDuration({ ...ctx, finishedAt: at('14:14') })).toBeNull();
    expect(measuredDuration({ ...ctx, finishedAt: at('14:15') })).toBe(15);
    expect(measuredDuration({ ...ctx, finishedAt: at('15:00') })).toBe(60);
    expect(measuredDuration({ ...ctx, finishedAt: at('15:01') })).toBeNull();
  });

  it('médiane, trois mesures au moins, 10 min d’écart pour un client', () => {
    expect(median([30, 90, 35])).toBe(35);
    expect(median([30, 40])).toBe(35);
    expect(proposeForService([45, 45], 30)).toBeNull();
    expect(proposeForService([41, 90, 38], 30)).toBe(40);
    expect(proposeForService([31, 32, 29], 30)).toBeNull();
    expect(proposeForClient([35, 35, 35], 30)).toBeNull();
    expect(proposeForClient([40, 40, 40], 30)).toBe(40);
    expect(proposeForClient([20, 20, 20], 30)).toBe(20);
  });
});

describe('durée d’un client', () => {
  it('+5 change ses prochaines réservations, pas le RDV affiché, ni le prix, ni le nombre de messages', async () => {
    const sami = h.client('33600000001');
    await h.reserver(sami, 'Coupe', 'Mardi 15 déc.', '14h');
    const messages = h.meta.sent.length;
    const [first] = await h.appointmentsOf(sami.from);
    for (let i = 0; i < 3; i++) await adjustClientDuration(h.db, { barberId, appointmentId: first!.id, delta: 5 });
    expect(minutes(await row(first!.id))).toBe(30);

    await sami.texte('Salut');
    // La liste des prestations garde la durée publique : le client n'est informé de rien.
    expect(JSON.stringify(sami.last())).toContain('30 min');
    await sami.choix('Coupe');
    await sami.choix('Vendredi 18 déc.');
    await sami.choix('14h');
    expect(sami.body()).not.toContain('45');
    await sami.choix('Oui');

    const second = (await h.appointmentsOf(sami.from)).find((a) => a.id !== first!.id)!;
    expect(minutes(second)).toBe(45);
    expect(second.priceCents).toBe(2000);
    expect(h.meta.sent.length - messages).toBeLessThanOrEqual(messages);
  });

  it('une réservation avec une durée propre prend autant de messages qu’une autre', async () => {
    const waId = '33600000002';
    const id = await newClient(waId, 'Nabil');
    await h.db.insert(clientDurations).values({ clientId: id, serviceId: coupe.id, minutes: 45 });
    await h.db.update(clients).set({ rgpdNoticeSentAt: h.now }).where(eq(clients.id, id));
    const nabil = h.client(waId, 'Nabil');
    await h.reserver(nabil, 'Coupe', 'Mardi 15 déc.', '14h');
    expect(nabil.sent()).toHaveLength(5);
    expect(minutes((await h.appointmentsOf(waId))[0]!)).toBe(45);
  });

  it('revenir à la durée de la prestation la suit de nouveau ; « peu importe » prend aussi sa durée', async () => {
    const id = await newClient('33600000001');
    const a = await appt(id, at('10:00'));
    await adjustClientDuration(h.db, { barberId, appointmentId: a.id, delta: 5 });
    const [candidate] = await candidatesFor(h.db, [{ id: barberId } as never], 'Coupe', id);
    expect(candidate!.service.durationMinutes).toBe(35);
    await adjustClientDuration(h.db, { barberId, appointmentId: a.id, delta: -5 });
    const [saved] = await h.db.select().from(clientDurations);
    expect(saved!.minutes).toBeNull();
  });
});

describe('« Fini »', () => {
  let clientId: string;
  beforeEach(async () => {
    clientId = await newClient('33600000001');
  });

  it('note l’heure et la durée, et sert de début au RDV suivant', async () => {
    const a = await appt(clientId, at('14:00'));
    const b = await appt(clientId, at('14:30'));
    expect(await finish(a.id, at('14:40'))).toBe(40);
    expect(await finish(b.id, at('15:10'))).toBe(30);
    expect((await row(a.id)).endsAt).toEqual(at('14:30'));
  });

  it('refusé avant l’heure, un autre jour, ou deux fois', async () => {
    const a = await appt(clientId, at('14:00'));
    const at_ = (now: Date) => finishAppointment(h.db, { barberId, appointmentId: a.id, now });
    expect(await at_(at('13:59'))).toBeNull();
    expect(await at_(at('14:10', '2026-12-16'))).toBeNull();
    expect(await at_(at('14:30'))).toEqual({ measured: 30 });
    expect(await at_(at('14:31'))).toBeNull();
  });

  it('client en retard, ou RDV déplacé le jour même : l’heure est notée, pas la durée', async () => {
    const late = await appt(clientId, at('10:00'), 30, { clientLateReportedAt: at('09:50'), clientLateMinutes: 10 });
    expect(await finish(late.id, at('10:40'))).toBeNull();
    expect((await row(late.id)).finishedAt).not.toBeNull();

    const moved = await appt(clientId, at('11:00'), 30, { source: 'barber' });
    expect((await moveByBarber(h.db, { barberId, appointmentId: moved.id, startsAt: at('11:30'), now: at('08:00'), groupingSeconds: 1 })).ok).toBe(true);
    expect(await finish(moved.id, at('12:00'))).toBeNull();
  });

  it('barber en retard : sans « Fini » au RDV précédent, pas de mesure ; avec, oui', async () => {
    const a = await appt(clientId, at('14:00'));
    const b = await appt(clientId, at('14:30'));
    await pressDelay(h.db, { barberId, kind: 'plus_20', now: at('14:05') });
    expect(await finish(b.id, at('15:20'))).toBeNull();

    await h.db.update(appointments).set({ finishedAt: null }).where(eq(appointments.id, b.id));
    await finish(a.id, at('14:50'));
    expect(await finish(b.id, at('15:20'))).toBe(30);
  });
});

describe('durées proposées', () => {
  let clientId: string;
  beforeEach(async () => {
    clientId = await newClient('33600000001');
  });

  it('trois mesures : une proposition pour la prestation et pour le client, rien ne change tout seul', async () => {
    await threeMeasures(clientId, 40);
    const list = await listProposals(h.db, barberId);
    expect(list.map((p) => [p.clientId, p.current, p.proposed])).toEqual([
      [null, 30, 40],
      [clientId, 30, 40],
    ]);
    const [s] = await h.db.select().from(services).where(eq(services.id, coupe.id));
    expect(s!.durationMinutes).toBe(30);

    expect(await answerProposal(h.db, { barberId, serviceId: coupe.id, clientId: null, accept: true, now: at('20:00', '2026-12-19') })).toBe(true);
    const [after] = await h.db.select().from(services).where(eq(services.id, coupe.id));
    expect(after!.durationMinutes).toBe(40);
    // Le client n'a plus 10 min d'écart avec la nouvelle durée.
    expect(await listProposals(h.db, barberId)).toEqual([]);
  });

  it('« Ignorer » : elle ne revient pas sans nouvelles mesures ; la réponse vaut pour ce client seulement', async () => {
    await threeMeasures(clientId, 45);
    const answer = (who: string | null, accept: boolean) =>
      answerProposal(h.db, { barberId, serviceId: coupe.id, clientId: who, accept, now: at('20:00', '2026-12-19') });
    expect(await answer(null, false)).toBe(true);
    expect(await answer(clientId, true)).toBe(true);
    expect(await listProposals(h.db, barberId)).toEqual([]);
    const [own] = await h.db.select().from(clientDurations).where(eq(clientDurations.clientId, clientId));
    expect(own!.minutes).toBe(45);
    expect(await answer(clientId, true)).toBe(false);
  });

  it('SUPPRIMER efface les mesures et la durée du client', async () => {
    await threeMeasures(clientId, 45);
    await h.db.insert(clientDurations).values({ clientId, serviceId: coupe.id, minutes: 35 });
    await eraseClient(h.db, { waId: '33600000001', now: at('20:00', '2026-12-19'), apply: true });
    expect(await h.db.select().from(clientDurations)).toEqual([]);
    const rows = await h.db.select().from(appointments);
    expect(rows.filter((a) => a.measuredMinutes !== null || a.finishedAt !== null)).toEqual([]);
    expect(await listProposals(h.db, barberId)).toEqual([]);
  });
});

describe('suppléments', () => {
  it('RDV à la main : durée et prix ajoutés ; le client qui le déplace les garde', async () => {
    await saveSupplement(h.db, barberId, { name: 'Contours', durationMinutes: 10, priceCents: 500, active: true });
    await saveSupplement(h.db, barberId, { name: 'Barbe', durationMinutes: 20, priceCents: 1000, active: true });
    const extras = await h.db.select().from(supplements);
    const sami = h.client('33600000001');
    await sami.texte('Salut'); // il a écrit : le RDV à la main sera relié à lui
    const added = await addManualAppointment(h.db, {
      barberId,
      serviceId: coupe.id,
      supplementIds: extras.map((s) => s.id),
      startsAt: at('14:00'),
      firstName: 'Sami',
      phone: sami.from,
      now: h.now,
    });
    expect(added.ok && added.linked).toBe(true);
    const [a] = await h.appointmentsOf(sami.from);
    expect([minutes(a!), a!.priceCents, a!.supplementNames]).toEqual([60, 3500, 'Contours + Barbe']);

    await sami.texte('Salut');
    await sami.choix('Modifier mon RDV');
    await sami.choix('Vendredi 18 déc.');
    await sami.choix('15h');
    expect(sami.body()).toContain('15h');
    await sami.choix('Oui');
    const [b] = await h.appointmentsOf(sami.from);
    expect(b!.startsAt).toEqual(at('15:00', '2026-12-18'));
    expect([minutes(b!), b!.priceCents, b!.supplementNames]).toEqual([60, 3500, 'Contours + Barbe']);
  });

  it('un supplément inconnu ou coupé est refusé', async () => {
    await saveSupplement(h.db, barberId, { name: 'Contours', durationMinutes: 10, priceCents: 500, active: false });
    const [off] = await h.db.select().from(supplements);
    const result = await addManualAppointment(h.db, {
      barberId,
      serviceId: coupe.id,
      supplementIds: [off!.id],
      startsAt: at('14:00'),
      firstName: 'Sami',
      phone: null,
      now: h.now,
    });
    expect(result).toEqual({ ok: false, reason: 'prestation' });
  });
});

describe('écran', () => {
  const login = async (token: string) => String((await h.app.inject({ method: 'GET', url: `/b/${token}` })).headers['set-cookie']).split(';')[0]!;
  const asGerant = async () => login((await createAccessLink(h.db, { role: 'gerant', salonId: h.karim.salon.id })).token);
  const asKarim = async () => login((await createAccessLink(h.db, { role: 'barber', salonId: h.karim.salon.id, barberId })).token);
  const get = (url: string, cookie: string) => h.app.inject({ method: 'GET', url, headers: { cookie } });
  const post = (path: string, form: Record<string, string>, cookie: string) =>
    h.app.inject({
      method: 'POST',
      url: `/ecran/barber/${barberId}/${path}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
      payload: new URLSearchParams(form).toString(),
    });

  it('un salarié a « Fini » et −5 / +5, mais c’est le gérant qui valide la durée d’une prestation', async () => {
    const clientId = await newClient('33600000001');
    await threeMeasures(clientId, 40);
    const a = await appt(clientId, at('14:00', '2026-12-22'));
    h.setNow(at('14:30', '2026-12-22'));
    const karim = await asKarim();

    const page = (await get(`/ecran/barber/${barberId}?jour=2026-12-22`, karim)).body;
    expect(page).toContain('>Fini<');
    expect(page).toContain('Durée pour Sami : 30 min');
    expect(page).toContain('(pour ce client seulement)');
    expect(page.match(/name="choix" value="oui"/g)).toHaveLength(1);

    expect((await post('proposition', { prestation: coupe.id, choix: 'oui' }, karim)).statusCode).toBe(403);
    expect((await post('duree', { rdv: a.id, delta: '5' }, karim)).statusCode).toBe(303);
    expect((await post('duree', { rdv: a.id, delta: '50' }, karim)).statusCode).toBe(400);
    expect((await post('fini', { rdv: a.id }, karim)).statusCode).toBe(303);
    expect((await post('fini', { rdv: a.id }, karim)).statusCode).toBe(409);

    const gerant = await asGerant();
    expect((await get(`/ecran/barber/${barberId}/reglages`, gerant)).body).toContain('Durées à revoir');
    expect((await post('proposition', { prestation: coupe.id, choix: 'oui' }, gerant)).statusCode).toBe(303);
    const [s] = await h.db.select().from(services).where(eq(services.id, coupe.id));
    expect(s!.durationMinutes).toBe(40);
  });

  it('les suppléments se règlent par le gérant et se cochent sur un nouveau RDV', async () => {
    const form = { nom: 'Contours', duree: '10', prix: '5', actif: 'on' };
    expect((await post('supplements', form, await asKarim())).statusCode).toBe(403);
    const gerant = await asGerant();
    expect((await post('supplements', form, gerant)).statusCode).toBe(303);
    expect((await post('supplements', { ...form, duree: '7' }, gerant)).statusCode).toBe(400);
    const [s] = await h.db.select().from(supplements);
    const karim = await asKarim();
    expect((await get(`/ecran/barber/${barberId}/ajouter`, karim)).body).toContain(`name="sup_${s!.id}"`);
    const res = await post('ajouter', { prenom: 'Sami', prestation: coupe.id, [`sup_${s!.id}`]: 'on', jour: DAY, heure: '14:00' }, karim);
    expect(res.statusCode).toBe(303);
    const [a] = await h.db.select().from(appointments);
    expect([minutes(a!), a!.priceCents]).toEqual([40, 2500]);
    expect((await get(`/ecran/barber/${barberId}?jour=${DAY}`, karim)).body).toContain('Coupe + Contours');
  });
});
