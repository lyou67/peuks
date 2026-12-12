/**
 * Heures de Paris : conversions et calendrier, y compris les changements d'heure
 * (2027 : passage à l'heure d'été le dimanche 28 mars, retour à l'heure d'hiver le dimanche 31 octobre).
 */
import { describe, expect, it } from 'vitest';
import {
  addDays,
  daysBetween,
  isoWeekday,
  parisDate,
  parisDateTime,
  parisOffsetMinutes,
  timeToMinutes,
} from '../src/agenda/time.js';

const h = (hhmm: string) => timeToMinutes(hhmm);

describe('heure de Paris → instant UTC', () => {
  it('hiver : 10h à Paris = 9h UTC', () => {
    expect(parisDateTime('2026-12-19', h('10:00')).toISOString()).toBe('2026-12-19T09:00:00.000Z');
  });

  it('été : 10h à Paris = 8h UTC', () => {
    expect(parisDateTime('2027-06-15', h('10:00')).toISOString()).toBe('2027-06-15T08:00:00.000Z');
  });

  it('autour du passage à l’heure d’été (28 mars 2027)', () => {
    expect(parisDateTime('2027-03-27', h('10:00')).toISOString()).toBe('2027-03-27T09:00:00.000Z');
    expect(parisDateTime('2027-03-28', h('01:30')).toISOString()).toBe('2027-03-28T00:30:00.000Z');
    // 2h30 n'existe pas ce jour-là : on tombe sur 3h30 (heure d'été)
    expect(parisDateTime('2027-03-28', h('02:30')).toISOString()).toBe('2027-03-28T01:30:00.000Z');
    expect(parisDateTime('2027-03-28', h('10:00')).toISOString()).toBe('2027-03-28T08:00:00.000Z');
    expect(parisDateTime('2027-03-30', h('10:00')).toISOString()).toBe('2027-03-30T08:00:00.000Z');
  });

  it('autour du retour à l’heure d’hiver (31 octobre 2027)', () => {
    expect(parisDateTime('2027-10-30', h('10:00')).toISOString()).toBe('2027-10-30T08:00:00.000Z');
    expect(parisDateTime('2027-10-31', h('01:30')).toISOString()).toBe('2027-10-30T23:30:00.000Z');
    expect(parisDateTime('2027-10-31', h('10:00')).toISOString()).toBe('2027-10-31T09:00:00.000Z');
    expect(parisDateTime('2027-11-02', h('10:00')).toISOString()).toBe('2027-11-02T09:00:00.000Z');
  });

  it('« 24:00 » = minuit le lendemain', () => {
    expect(parisDateTime('2026-12-19', h('24:00')).toISOString()).toBe('2026-12-19T23:00:00.000Z');
  });

  it('accepte le format de Postgres (14:30:00)', () => {
    expect(timeToMinutes('14:30:00')).toBe(870);
    expect(() => timeToMinutes('14h30')).toThrow();
  });

  it('décalage : +60 min l’hiver, +120 l’été', () => {
    expect(parisOffsetMinutes(new Date('2026-12-19T12:00:00Z'))).toBe(60);
    expect(parisOffsetMinutes(new Date('2027-07-01T12:00:00Z'))).toBe(120);
  });
});

describe('dates de calendrier', () => {
  it('date locale d’un instant (23h30 UTC le 31 décembre = 1er janvier à Paris)', () => {
    expect(parisDate(new Date('2026-12-31T23:30:00Z'))).toBe('2027-01-01');
    expect(parisDate(new Date('2026-12-31T22:30:00Z'))).toBe('2026-12-31');
  });

  it('ajoute des jours sans se tromper aux fins de mois, d’année et au changement d’heure', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2027-02-27', 2)).toBe('2027-03-01');
    expect(addDays('2027-03-27', 1)).toBe('2027-03-28');
    expect(addDays('2027-03-28', 1)).toBe('2027-03-29');
    expect(addDays('2027-10-31', 1)).toBe('2027-11-01');
  });

  it('jour de la semaine ISO (1 = lundi, 7 = dimanche)', () => {
    expect(isoWeekday('2026-12-14')).toBe(1);
    expect(isoWeekday('2026-12-19')).toBe(6);
    expect(isoWeekday('2026-12-20')).toBe(7);
  });

  it('écart en jours', () => {
    expect(daysBetween('2026-12-14', '2026-12-15')).toBe(1);
    expect(daysBetween('2027-03-27', '2027-03-29')).toBe(2);
  });
});
