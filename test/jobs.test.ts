/**
 * File de tâches : idempotence, concurrence, RDV annulé ou déplacé, nouvelles tentatives.
 * Vrai Postgres en mémoire (PGlite). La vraie concurrence entre deux connexions (SKIP LOCKED)
 * se vérifie sur Supabase avec `npm run db:check-skip-locked`.
 */
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { manualClock } from '../src/clock.js';
import type { Db } from '../src/db/client.js';
import { appointments, clients, jobs, outboundMessages } from '../src/db/schema.js';
import { claimDueJobs, enqueue, retryDelayMs } from '../src/jobs/queue.js';
import { createWorker, type JobHandler } from '../src/jobs/worker.js';
import { createSender } from '../src/whatsapp/sender.js';
import { TEMPLATES } from '../src/whatsapp/templates.js';
import { createTestDb, fakeGraphApi, seedBarber } from './helpers.js';

const silent = { info() {}, warn() {}, error() {} };
const T0 = '2026-12-18T09:00:00Z';

let db: Db;
let clock: ReturnType<typeof manualClock>;
let seed: Awaited<ReturnType<typeof seedBarber>>;

beforeEach(async () => {
  ({ db } = await createTestDb());
  seed = await seedBarber(db);
  clock = manualClock(T0);
});

async function makeAppointment(startsAt = '2026-12-19T13:00:00Z') {
  const [client] = await db
    .insert(clients)
    .values({ whatsappNumberId: seed.number.id, waId: '33600000009', firstName: 'Sami' })
    .returning();
  const start = new Date(startsAt);
  const [appt] = await db
    .insert(appointments)
    .values({
      barberId: seed.barber.id,
      clientId: client!.id,
      startsAt: start,
      endsAt: new Date(start.getTime() + 30 * 60_000),
      status: 'confirme',
    })
    .returning();
  return { client: client!, appt: appt! };
}

function workerWith(handlers: Record<string, JobHandler>) {
  return createWorker({ db, clock, log: silent, handlers });
}

describe('planification', () => {
  it('une même dedupeKey ne crée qu’une seule tâche', async () => {
    const a = await enqueue(db, { type: 'x', runAt: clock(), dedupeKey: 'rappel:1' });
    const b = await enqueue(db, { type: 'x', runAt: clock(), dedupeKey: 'rappel:1' });
    expect(a).not.toBeNull();
    expect(b).toBeNull();
    expect(await db.select().from(jobs)).toHaveLength(1);
  });

  it('ne prend que les tâches dues (heure passée)', async () => {
    await enqueue(db, { type: 'x', runAt: new Date('2026-12-18T08:59:00Z') });
    await enqueue(db, { type: 'x', runAt: new Date('2026-12-18T09:30:00Z') });
    const claimed = await claimDueJobs(db, { now: clock(), limit: 10 });
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({ status: 'en_cours', attempts: 1 });
    // La même tâche n'est pas reprise tant qu'elle est en cours.
    expect(await claimDueJobs(db, { now: clock(), limit: 10 })).toHaveLength(0);
  });

  it('reprend une tâche « en_cours » abandonnée depuis plus de 5 minutes (serveur coupé)', async () => {
    await enqueue(db, { type: 'x', runAt: clock() });
    await claimDueJobs(db, { now: clock(), limit: 10 });
    clock.advance(4 * 60_000);
    expect(await claimDueJobs(db, { now: clock(), limit: 10 })).toHaveLength(0);
    clock.advance(2 * 60_000);
    const again = await claimDueJobs(db, { now: clock(), limit: 10 });
    expect(again).toHaveLength(1);
    expect(again[0]!.attempts).toBe(2);
  });
});

describe('worker', () => {
  it('passe la tâche à « fait » et vide les données personnelles si demandé', async () => {
    await enqueue(db, { type: 'secret', runAt: clock(), payload: { texte: 'Salut' } });
    const runs: unknown[] = [];
    const w = workerWith({ secret: { clearPayloadWhenDone: true, run: async (j) => void runs.push(j.payload) } });
    expect(await w.runUntilIdle()).toBe(1);
    expect(runs).toEqual([{ texte: 'Salut' }]);
    const [job] = await db.select().from(jobs);
    expect(job).toMatchObject({ status: 'fait', payload: {}, lockedAt: null });
    expect(job!.finishedAt?.toISOString()).toBe(new Date(T0).toISOString());
  });

  it('réessaie avec un délai croissant (1, 5, 30, 120 min) puis passe en « echec » et le loggue', async () => {
    await enqueue(db, { type: 'casse', runAt: clock(), maxAttempts: 5 });
    const errors: string[] = [];
    const w = createWorker({
      db,
      clock,
      log: { ...silent, error: (_o: object, msg: string) => void errors.push(msg) },
      handlers: { casse: { run: async () => { throw new Error('Meta indisponible'); } } },
    });
    const delays: number[] = [];
    for (let i = 1; i <= 4; i++) {
      await w.runOnce();
      const [job] = await db.select().from(jobs);
      expect(job).toMatchObject({ status: 'a_faire', attempts: i, lastError: 'Meta indisponible' });
      delays.push((job!.runAt.getTime() - clock().getTime()) / 60_000);
      // Pas reprise avant l'heure prévue.
      expect(await w.runOnce()).toBe(0);
      clock.set(job!.runAt);
    }
    expect(delays).toEqual([1, 5, 30, 120]);
    await w.runOnce();
    const [job] = await db.select().from(jobs);
    expect(job).toMatchObject({ status: 'echec', attempts: 5 });
    expect(errors).toEqual(['Tâche en ÉCHEC après toutes les tentatives']);
    expect(retryDelayMs(99)).toBe(120 * 60_000);
  });

  it('un type de tâche inconnu ne plante pas le worker (nouvelle tentative)', async () => {
    await enqueue(db, { type: 'inconnu', runAt: clock() });
    await workerWith({}).runOnce();
    const [job] = await db.select().from(jobs);
    expect(job).toMatchObject({ status: 'a_faire', lastError: 'Type de tâche inconnu : inconnu' });
  });

  it('ignore une tâche dont le RDV a été annulé entre-temps', async () => {
    const { appt } = await makeAppointment();
    await enqueue(db, { type: 'rappel', runAt: clock(), appointment: { id: appt.id, startsAt: appt.startsAt } });
    await db.update(appointments).set({ status: 'annule' }).where(eq(appointments.id, appt.id));
    let ran = false;
    await workerWith({ rappel: { run: async () => void (ran = true) } }).runUntilIdle();
    expect(ran).toBe(false);
    expect((await db.select().from(jobs))[0]!.status).toBe('ignore');
  });

  it('ignore une tâche dont le RDV a été déplacé entre-temps', async () => {
    const { appt } = await makeAppointment();
    await enqueue(db, { type: 'rappel', runAt: clock(), appointment: { id: appt.id, startsAt: appt.startsAt } });
    await db
      .update(appointments)
      .set({ startsAt: new Date('2026-12-19T15:00:00Z'), endsAt: new Date('2026-12-19T15:30:00Z') })
      .where(eq(appointments.id, appt.id));
    let ran = false;
    await workerWith({ rappel: { run: async () => void (ran = true) } }).runUntilIdle();
    expect(ran).toBe(false);
    expect((await db.select().from(jobs))[0]!.status).toBe('ignore');
  });

  it('traite une tâche dont le RDV est toujours là, à la même heure', async () => {
    const { appt } = await makeAppointment();
    await enqueue(db, { type: 'rappel', runAt: clock(), appointment: { id: appt.id, startsAt: appt.startsAt } });
    let ran = 0;
    await workerWith({ rappel: { run: async () => void ran++ } }).runUntilIdle();
    expect(ran).toBe(1);
    expect((await db.select().from(jobs))[0]!.status).toBe('fait');
  });

  it('deux workers en même temps : chaque tâche n’est traitée qu’une fois', async () => {
    for (let i = 0; i < 12; i++) await enqueue(db, { type: 'compte', runAt: clock(), payload: { i } });
    const seen: number[] = [];
    const handlers = { compte: { run: async (j: { payload: unknown }) => void seen.push((j.payload as { i: number }).i) } };
    const w1 = createWorker({ db, clock, log: silent, handlers, batchSize: 2 });
    const w2 = createWorker({ db, clock, log: silent, handlers, batchSize: 2 });
    await Promise.all([w1.runUntilIdle(), w2.runUntilIdle(), w1.runUntilIdle()]);
    expect(seen.sort((a, b) => a - b)).toEqual([...Array(12).keys()]);
  });
});

describe('idempotence : une tâche rejouée n’envoie qu’un seul message', () => {
  it('serveur coupé après l’envoi, avant « fait » : la reprise n’envoie rien de plus', async () => {
    const { client, appt } = await makeAppointment();
    const meta = fakeGraphApi();
    const sender = createSender(db, meta.api, { clock });
    let crash = true;
    const handler: JobHandler = {
      async run() {
        await sender.smartSend({
          from: { id: seed.number.id, phoneNumberId: seed.number.phoneNumberId },
          to: { kind: 'client', clientId: client.id, waId: client.waId },
          purpose: 'rappel',
          sendKey: `rappel:${appt.id}`,
          appointmentId: appt.id,
          template: { def: TEMPLATES.rappelVeille, params: { heure: '14h', barber: 'Karim', prestation: 'coupe' }, buttonIds: ['a', 'b'] },
        });
        if (crash) {
          crash = false;
          throw new Error('serveur coupé');
        }
      },
    };
    await enqueue(db, { type: 'rappel', runAt: clock(), appointment: { id: appt.id, startsAt: appt.startsAt } });
    const w = workerWith({ rappel: handler });
    await w.runOnce();
    clock.advance(60_000);
    await w.runUntilIdle();
    expect(meta.sent).toHaveLength(1);
    expect(await db.select().from(outboundMessages)).toHaveLength(1);
    expect((await db.select().from(jobs))[0]!.status).toBe('fait');
  });
});
