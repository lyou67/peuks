/**
 * Les nouvelles règles de créneaux dans le parcours du bot : une heure collée à un RDV est proposée
 * et se réserve ; au « Oui », seule la place libre compte.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parisDateTime } from '../src/agenda/time.js';
import { appointments } from '../src/db/schema.js';
import { createHarness, type Harness } from './harness.js';

const SAMI = '33600000001';
const at = (hour: number, minute = 0) => parisDateTime('2026-12-15', hour * 60 + minute);

let h: Harness;

beforeEach(async () => {
  h = await createHarness();
});

afterEach(async () => {
  await h.close();
});

/** Un RDV saisi par le barber, sans client. */
const busy = (from: Date, to: Date) =>
  h.db.insert(appointments).values({ barberId: h.karim.barber.id, startsAt: from, endsAt: to, status: 'confirme', source: 'barber' });

describe('créneaux dans le parcours', () => {
  it('après une barbe de 20 min à 10h, « 10h20 » est dans la première liste et se réserve', async () => {
    await busy(at(10), at(10, 20));
    const sami = h.client(SAMI);
    await h.reserver(sami, 'Coupe', 'Mardi 15 déc.', '10h20');
    const [rdv] = await h.appointmentsOf(SAMI);
    expect(rdv!.startsAt).toEqual(at(10, 20));
    expect(h.meta.sent).toHaveLength(5); // comme avant : pas de message en plus
  });

  it('au « Oui », une place libre reste prise même si elle laisse désormais un petit trou', async () => {
    const sami = h.client(SAMI);
    await sami.texte('Salut');
    await sami.choix('Coupe');
    await sami.choix('Mardi 15 déc.');
    await sami.choix('11h');
    await busy(at(11, 40), at(12, 10)); // entre-temps : il reste 10 min entre les deux
    await sami.choix('Oui');
    expect((await h.appointmentsOf(SAMI))[0]!.startsAt).toEqual(at(11));
    expect(sami.body()).toMatch(/^C'est calé/);
  });
});
