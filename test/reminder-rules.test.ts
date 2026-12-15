/**
 * Règles pures des rappels : éligibilité (jours, habitués, nouveaux clients, très demandé, forçage),
 * heures d'envoi (changement d'heure), annulation tardive, plages de la liste d'attente.
 */
import { describe, expect, it } from 'vitest';
import {
  isLateCancel,
  isReliableRegular,
  morningApplies,
  morningSendTime,
  plageRange,
  reminderDecision,
  reminderSendTime,
} from '../src/reminders/rules.js';

const REGULAR = { honoredCount: 5, lateCancelCount: 0 };
const NEW_CLIENT = { honoredCount: 0, lateCancelCount: 0 };

/** RDV à 14h (Paris, hiver) le jour donné de décembre 2026 : 14 = lundi … 20 = dimanche. */
const rdv = (day: number) => new Date(`2026-12-${day}T13:00:00Z`);
const decide = (day: number, client = REGULAR, opts: { remindEveryone?: boolean; veryRequested?: boolean } = {}) =>
  reminderDecision({ startsAt: rdv(day), client, remindEveryone: opts.remindEveryone ?? false, veryRequested: opts.veryRequested ?? false });

describe('habitué fiable', () => {
  it('5 RDV honorés et aucune annulation tardive', () => {
    expect(isReliableRegular({ honoredCount: 5, lateCancelCount: 0 })).toBe(true);
    expect(isReliableRegular({ honoredCount: 4, lateCancelCount: 0 })).toBe(false);
    expect(isReliableRegular({ honoredCount: 20, lateCancelCount: 1 })).toBe(false);
  });
});

describe('éligibilité au rappel de la veille', () => {
  it('habitué fiable : pas de rappel du mardi au jeudi', () => {
    expect(decide(15)).toEqual({ send: false, reason: 'habitue_fiable_semaine' }); // mardi
    expect(decide(16).send).toBe(false); // mercredi
    expect(decide(17).send).toBe(false); // jeudi
  });

  it('habitué fiable : toujours un rappel le vendredi et le samedi', () => {
    expect(decide(18)).toEqual({ send: true, reason: 'vendredi_samedi' });
    expect(decide(19)).toEqual({ send: true, reason: 'vendredi_samedi' });
  });

  it('habitué fiable : rappel le lundi et le dimanche (seuls mardi à jeudi sont sautés)', () => {
    expect(decide(14).send).toBe(true); // lundi
    expect(decide(20).send).toBe(true); // dimanche
  });

  it('nouveau client, ou client pas encore fiable : toujours, même en semaine', () => {
    expect(decide(15, NEW_CLIENT)).toEqual({ send: true, reason: 'client_pas_habitue' });
    expect(decide(15, { honoredCount: 4, lateCancelCount: 0 }).send).toBe(true);
    // Un habitué avec une annulation tardive (ou un lapin) n'est plus fiable.
    expect(decide(16, { honoredCount: 9, lateCancelCount: 1 }).send).toBe(true);
  });

  it('créneau très demandé : rappel même pour un habitué en semaine', () => {
    expect(decide(15, REGULAR, { veryRequested: true })).toEqual({ send: true, reason: 'tres_demande' });
  });

  it('le salon peut forcer le rappel pour tout le monde', () => {
    expect(decide(15, REGULAR, { remindEveryone: true })).toEqual({ send: true, reason: 'salon_force' });
  });
});

describe('heures d’envoi', () => {
  it('rappel : la veille à 18h, heure de Paris (hiver : 17h UTC)', () => {
    expect(reminderSendTime(rdv(15), '18:00').toISOString()).toBe('2026-12-14T17:00:00.000Z');
  });

  it('rappel réglable par salon', () => {
    expect(reminderSendTime(rdv(15), '19:30:00').toISOString()).toBe('2026-12-14T18:30:00.000Z');
  });

  it('changement d’heure de printemps : RDV le dimanche 28 mars 2027, rappel samedi 27 à 18h (UTC+1)', () => {
    const rdvDimanche = new Date('2027-03-28T12:00:00Z'); // 14h à Paris (UTC+2)
    expect(reminderSendTime(rdvDimanche, '18:00').toISOString()).toBe('2027-03-27T17:00:00.000Z');
  });

  it('changement d’heure de printemps : RDV le lundi 29 mars, rappel dimanche 28 à 18h, déjà à l’heure d’été (UTC+2)', () => {
    const rdvLundi = new Date('2027-03-29T12:00:00Z');
    expect(reminderSendTime(rdvLundi, '18:00').toISOString()).toBe('2027-03-28T16:00:00.000Z');
  });

  it('changement d’heure d’automne : RDV le lundi 26 octobre 2026, rappel dimanche 25 à 18h (UTC+1)', () => {
    const rdvLundi = new Date('2026-10-26T13:00:00Z');
    expect(reminderSendTime(rdvLundi, '18:00').toISOString()).toBe('2026-10-25T17:00:00.000Z');
  });

  it('message du matin : le jour du RDV à 8h (Paris)', () => {
    expect(morningSendTime(rdv(15), '08:00').toISOString()).toBe('2026-12-15T07:00:00.000Z');
  });

  it('le message de 10h n’a de sens que si le RDV commence au moins 1 h après l’heure limite', () => {
    const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 15, h - 1, m)); // heure de Paris, hiver
    expect(morningApplies(at(11), '10:00', 60)).toBe(true);
    expect(morningApplies(at(10, 59), '10:00', 60)).toBe(false);
    expect(morningApplies(at(10), '10:00', 60)).toBe(false);
    expect(morningApplies(at(14), '10:00', 60)).toBe(true);
  });
});

describe('annulation tardive', () => {
  const start = new Date('2026-12-15T13:00:00Z');
  it('à moins de 3 h du RDV', () => {
    expect(isLateCancel(start, new Date('2026-12-15T10:01:00Z'), 3)).toBe(true);
    expect(isLateCancel(start, new Date('2026-12-15T09:59:00Z'), 3)).toBe(false);
    expect(isLateCancel(start, new Date('2026-12-14T13:00:00Z'), 3)).toBe(false);
  });
});

describe('plages de la liste d’attente', () => {
  it('matin / après-midi / soir, heure de Paris', () => {
    expect(plageRange('2026-12-15', 'm')).toEqual({ from: new Date('2026-12-14T23:00:00Z'), to: new Date('2026-12-15T11:00:00Z') });
    expect(plageRange('2026-12-15', 'a')).toEqual({ from: new Date('2026-12-15T11:00:00Z'), to: new Date('2026-12-15T16:00:00Z') });
    expect(plageRange('2026-12-15', 's')).toEqual({ from: new Date('2026-12-15T16:00:00Z'), to: new Date('2026-12-15T23:00:00Z') });
  });
});
