/** `npm run simulate` : les deux parcours de report (même numéro, lien wa.me), joués contre la vraie app. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findDaySlots } from '../src/agenda/availability.js';
import { timeBlocks, workingHours } from '../src/db/schema.js';
import { numberByDisplay, removeSimulatedColleague, simulateColleague, simulateFullDay } from '../src/whatsapp/simulate-actions.js';
import { parseWaMeLink, readLastLink, readLastNumber, recordLastMessage } from '../src/whatsapp/simulation.js';
import { createHarness, type Harness } from './harness.js';

const SAMI = '33700000001';
let h: Harness;
let phoneNumberId: string;
let dir: string;

beforeEach(async () => {
  h = await createHarness();
  phoneNumberId = h.karim.number.phoneNumberId;
  dir = mkdtempSync(join(tmpdir(), 'simu-'));
});
afterEach(async () => {
  await h.close();
  rmSync(dir, { recursive: true, force: true });
});

const sami = (number?: string) => h.client(SAMI, 'Sami', number);

async function toSlot() {
  expect(await simulateFullDay(h.db, { phoneNumberId, now: h.now })).toContain('Karim est complet le mardi 15 déc.');
  await sami().texte('Salut');
  await sami().choix('Coupe');
  await sami().choix('Mardi 15 déc.');
  await sami().choix('11h');
}

describe('npm run simulate, report vers un collègue', () => {
  it('même numéro : collegue, complet, puis réservation chez Rayan', async () => {
    await simulateColleague(h.db, { phoneNumberId, ownNumber: false, now: h.now });
    await toSlot();
    expect(sami().body()).toContain('avec Rayan');
    await sami().choix('Oui');
    expect(await h.appointmentsOf(SAMI)).toEqual([expect.objectContaining({ source: 'report_collegue' })]);
  });

  it('collegue numero : le lien est noté, « lien » envoie le code au numéro de Rayan', async () => {
    await simulateColleague(h.db, { phoneNumberId, ownNumber: true, now: h.now });
    await toSlot();
    recordLastMessage(SAMI, sami().last(), dir, phoneNumberId);
    const target = parseWaMeLink(readLastLink(SAMI, dir)!)!;
    const rayanNumber = await numberByDisplay(h.db, target.digits);
    expect(rayanNumber).toBe('SIMU-COLLEGUE');

    await sami(rayanNumber).texte(target.text);
    expect(sami(rayanNumber).body()).toContain('avec Rayan');
    recordLastMessage(SAMI, sami(rayanNumber).last(), dir, rayanNumber);
    // « choix » répondra à Rayan, et le lien reste disponible.
    expect(readLastNumber(SAMI, dir)).toBe(rayanNumber);
    expect(readLastLink(SAMI, dir)).not.toBeNull();
    await sami(rayanNumber).choix('Oui');
    expect(await h.appointmentsOf(SAMI)).toHaveLength(1);
  });

  it('un mercredi : le congé de démo ne tombe pas sur Rayan le jeudi à tester', async () => {
    h.setNow('2026-12-16T08:00:00Z');
    await simulateColleague(h.db, { phoneNumberId, ownNumber: false, now: h.now });
    await h.db.delete(timeBlocks).where(eq(timeBlocks.barberId, h.karim.barber.id));
    expect(await simulateFullDay(h.db, { phoneNumberId, now: h.now })).toContain('jeudi 17 déc.');
    await sami().texte('Salut');
    await sami().choix('Coupe');
    await sami().choix('Jeudi 17 déc.');
    expect(sami().body()).toContain('Rayan a de la place');
  });

  it('complet : plus aucun créneau, même pour la prestation la plus courte et une fin à 19h40', async () => {
    const id = h.karim.barber.id;
    await h.db.update(workingHours).set({ endTime: '19:40' }).where(and(eq(workingHours.barberId, id), eq(workingHours.startTime, '14:00')));
    await simulateFullDay(h.db, { phoneNumberId, now: h.now });
    const barber = { id, slotStepMinutes: 30, minBookingNoticeMinutes: 0 };
    expect(await findDaySlots(h.db, { barber, durationMinutes: 20, now: h.now }, '2026-12-15')).toEqual([]);
  });

  it('collegue retirer : Rayan part, les faux RDV sont effacés ; « collegue » le fait revenir', async () => {
    await simulateColleague(h.db, { phoneNumberId, ownNumber: false, now: h.now });
    await simulateFullDay(h.db, { phoneNumberId, now: h.now });
    expect(await removeSimulatedColleague(h.db, { phoneNumberId, now: h.now })).toMatch(/[1-9]\d+ faux RDV effacé/);
    await sami().texte('Salut');
    await sami().choix('Coupe');
    expect(sami().titles()).toContain('Mardi 15 déc.');
    await simulateColleague(h.db, { phoneNumberId, ownNumber: false, now: h.now });
  });
});
