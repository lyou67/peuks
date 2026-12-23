/** `npm run simulate` : les deux parcours de report (même numéro, lien wa.me), joués contre la vraie app. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
  it('même numéro : collegue, complet, puis réservation chez Yanis', async () => {
    await simulateColleague(h.db, { phoneNumberId, ownNumber: false, now: h.now });
    await toSlot();
    expect(sami().body()).toContain('avec Yanis');
    await sami().choix('Oui');
    expect(await h.appointmentsOf(SAMI)).toEqual([expect.objectContaining({ source: 'report_collegue' })]);
  });

  it('collegue numero : le lien est noté, « lien » envoie le code au numéro de Yanis', async () => {
    await simulateColleague(h.db, { phoneNumberId, ownNumber: true, now: h.now });
    await toSlot();
    recordLastMessage(SAMI, sami().last(), dir, phoneNumberId);
    const target = parseWaMeLink(readLastLink(SAMI, dir)!)!;
    const yanisNumber = await numberByDisplay(h.db, target.digits);
    expect(yanisNumber).toBe('SIMU-COLLEGUE');

    await sami(yanisNumber).texte(target.text);
    expect(sami(yanisNumber).body()).toContain('avec Yanis');
    recordLastMessage(SAMI, sami(yanisNumber).last(), dir, yanisNumber);
    // « choix » répondra à Yanis, et le lien reste disponible.
    expect(readLastNumber(SAMI, dir)).toBe(yanisNumber);
    expect(readLastLink(SAMI, dir)).not.toBeNull();
    await sami(yanisNumber).choix('Oui');
    expect(await h.appointmentsOf(SAMI)).toHaveLength(1);
  });

  it('collegue retirer : Yanis part, les faux RDV sont effacés ; « collegue » le fait revenir', async () => {
    await simulateColleague(h.db, { phoneNumberId, ownNumber: false, now: h.now });
    await simulateFullDay(h.db, { phoneNumberId, now: h.now });
    expect(await removeSimulatedColleague(h.db, { phoneNumberId, now: h.now })).toMatch(/1[0-9] faux RDV effacé/);
    await sami().texte('Salut');
    await sami().choix('Coupe');
    expect(sami().titles()).toContain('Mardi 15 déc.');
    await simulateColleague(h.db, { phoneNumberId, ownNumber: false, now: h.now });
  });
});
