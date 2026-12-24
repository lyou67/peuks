/**
 * Calcul des créneaux libres (fonctions pures, sans base).
 * Agenda type de Karim : du mardi au samedi, 10h-13h et 14h-19h.
 */
import { describe, expect, it } from 'vitest';
import {
  computeDaySlotDetails,
  computeDaySlots,
  isFree,
  listBookableDays,
  suggestSlots,
  type Interval,
  type SlotRules,
  type WorkingRange,
} from '../src/agenda/slots.js';
import { parisDateTime, timeToMinutes } from '../src/agenda/time.js';

const KARIM: WorkingRange[] = [2, 3, 4, 5, 6].flatMap((weekday) => [
  { weekday, startTime: '10:00:00', endTime: '13:00:00' },
  { weekday, startTime: '14:00:00', endTime: '19:00:00' },
]);

/** Instant « date + heure à Paris ». */
const at = (date: string, hhmm: string) => parisDateTime(date, timeToMinutes(hhmm));
const busy = (date: string, from: string, to: string): Interval => ({ start: at(date, from), end: at(date, to) });

/** Heures locales (« 10:00 ») des créneaux, plus lisibles dans les tests. */
function heures(slots: Date[]): string[] {
  return slots.map((d) =>
    new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' }).format(d),
  );
}

function rules(over: Partial<SlotRules> = {}): SlotRules {
  return {
    workingHours: KARIM,
    busy: [],
    durationMinutes: 30,
    stepMinutes: 30,
    notBefore: new Date('2000-01-01T00:00:00Z'),
    ...over,
  };
}

const MARDI = '2026-12-15';

describe('créneaux d’un jour', () => {
  it('deux plages avec la pause : rien entre 13h et 14h, la prestation tient dans la plage', () => {
    const slots = heures(computeDaySlots(MARDI, rules()));
    expect(slots).toEqual([
      '10:00', '10:30', '11:00', '11:30', '12:00', '12:30',
      '14:00', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00', '17:30', '18:00', '18:30',
    ]);
  });

  it('vendredi 10h-12h30 et 14h-19h (prière du vendredi) : rien entre 12h30 et 14h, et la coupe + barbe de 45 min jamais à 12h', () => {
    const VENDREDI = '2026-12-18';
    const plages: WorkingRange[] = [
      { weekday: 5, startTime: '10:00:00', endTime: '12:30:00' },
      { weekday: 5, startTime: '14:00:00', endTime: '19:00:00' },
    ];
    const pendantLaPause = (h: string) => h >= '12:30' && h < '14:00';

    const coupe = heures(computeDaySlots(VENDREDI, rules({ workingHours: plages, durationMinutes: 30 })));
    expect(coupe.filter(pendantLaPause)).toEqual([]);
    expect(coupe.slice(0, 6)).toEqual(['10:00', '10:30', '11:00', '11:30', '12:00', '14:00']); // 12h-12h30 tient

    const coupeBarbe = heures(computeDaySlots(VENDREDI, rules({ workingHours: plages, durationMinutes: 45 })));
    expect(coupeBarbe.filter(pendantLaPause)).toEqual([]);
    expect(coupeBarbe).not.toContain('12:00'); // 12h + 45 min = 12h45 : déborderait sur la pause
    expect(coupeBarbe.slice(0, 6)).toEqual(['10:00', '10:30', '11:00', '11:30', '11:45', '14:00']); // 11h45 finit pile à la pause
  });

  it('les instants sont bien en UTC (10h Paris l’hiver = 9h UTC)', () => {
    expect(computeDaySlots(MARDI, rules())[0]!.toISOString()).toBe('2026-12-15T09:00:00.000Z');
  });

  it('durées variées : 45 min ne peut pas commencer à 12h30 ni à 18h30, 20 min si', () => {
    const s45 = heures(computeDaySlots(MARDI, rules({ durationMinutes: 45 })));
    expect(s45).toHaveLength(15); // 14 sur la grille + 12h15, collé à la pause
    expect(s45).toContain('12:15');
    expect(s45).toContain('12:00');
    expect(s45).not.toContain('12:30');
    expect(s45.at(-1)).toBe('18:00');

    const s20 = heures(computeDaySlots(MARDI, rules({ durationMinutes: 20 })));
    expect(s20).toHaveLength(17);
    expect(s20).toContain('12:40');
    expect(s20).toContain('12:30');
    expect(s20.at(-1)).toBe('18:30');
  });

  it('écart de 15 min réglable par barber', () => {
    const s = heures(computeDaySlots(MARDI, rules({ stepMinutes: 15 })));
    expect(s.slice(0, 3)).toEqual(['10:00', '10:15', '10:30']);
    expect(s).toContain('12:30');
    expect(s).not.toContain('12:45');
  });

  it('jour non travaillé (lundi, dimanche) : aucun créneau', () => {
    expect(computeDaySlots('2026-12-14', rules())).toEqual([]);
    expect(computeDaySlots('2026-12-20', rules())).toEqual([]);
  });

  it('jour off (bloc sur toute la journée) : aucun créneau', () => {
    const off: Interval = { start: at(MARDI, '00:00'), end: at('2026-12-16', '00:00') };
    expect(computeDaySlots(MARDI, rules({ busy: [off] }))).toEqual([]);
  });

  it('créneau bloqué 15h-16h : ce qui le chevauche disparaît, ce qui le touche reste', () => {
    const b = [busy(MARDI, '15:00', '16:00')];
    const s30 = heures(computeDaySlots(MARDI, rules({ busy: b })));
    expect(s30).toContain('14:30'); // 14h30-15h touche le blocage sans le chevaucher
    expect(s30).not.toContain('15:00');
    expect(s30).not.toContain('15:30');
    expect(s30).toContain('16:00');

    const s45 = heures(computeDaySlots(MARDI, rules({ busy: b, durationMinutes: 45 })));
    expect(s45).not.toContain('14:30'); // 14h30-15h15 chevauche
    expect(s45).toContain('14:00');
  });

  it('RDV existants de durées différentes', () => {
    const b = [busy(MARDI, '10:00', '10:45'), busy(MARDI, '14:00', '14:20')];
    const s = heures(computeDaySlots(MARDI, rules({ busy: b })));
    expect(s.slice(0, 2)).toEqual(['10:45', '11:00']); // 10h30 chevauche ; 10h45 colle au RDV
    expect(s).not.toContain('14:00');
    expect(s).toContain('14:30');
  });

  it('délai minimum : rien dans le passé ni trop proche', () => {
    // Il est 11h10, délai 60 min → premier créneau possible 12h10 → 12h30
    const s = heures(computeDaySlots(MARDI, rules({ notBefore: at(MARDI, '12:10') })));
    expect(s[0]).toBe('12:30');
    expect(s[1]).toBe('14:00');
    // Créneau pile à l'heure limite : accepté
    expect(heures(computeDaySlots(MARDI, rules({ notBefore: at(MARDI, '12:00') })))[0]).toBe('12:00');
  });

  it('deux plages qui se touchent (10h-13h + 13h-19h) : une prestation peut passer 13h', () => {
    const wh: WorkingRange[] = [
      { weekday: 2, startTime: '10:00', endTime: '13:00' },
      { weekday: 2, startTime: '13:00', endTime: '19:00' },
    ];
    const s = heures(computeDaySlots(MARDI, rules({ workingHours: wh, durationMinutes: 45 })));
    expect(s).toContain('12:30');
    expect(s).toContain('13:00');
  });
});

describe('changement d’heure', () => {
  it('samedi avant / mardi après le passage à l’heure d’été : 10h reste 10h à Paris', () => {
    expect(computeDaySlots('2027-03-27', rules())[0]!.toISOString()).toBe('2027-03-27T09:00:00.000Z');
    expect(computeDaySlots('2027-03-30', rules())[0]!.toISOString()).toBe('2027-03-30T08:00:00.000Z');
    expect(heures(computeDaySlots('2027-03-30', rules()))).toHaveLength(16);
  });

  it('samedi avant / mardi après le retour à l’heure d’hiver', () => {
    expect(computeDaySlots('2027-10-30', rules())[0]!.toISOString()).toBe('2027-10-30T08:00:00.000Z');
    expect(computeDaySlots('2027-11-02', rules())[0]!.toISOString()).toBe('2027-11-02T09:00:00.000Z');
  });

  it('la nuit du passage à l’heure d’été, une plage 1h-4h ne dure que 2 h réelles', () => {
    const nuit: WorkingRange[] = [{ weekday: 7, startTime: '01:00', endTime: '04:00' }];
    const s = heures(computeDaySlots('2027-03-28', rules({ workingHours: nuit })));
    expect(s).toEqual(['01:00', '01:30', '03:00', '03:30']);
  });

  it('la nuit du retour à l’heure d’hiver, une plage 1h-4h dure 4 h réelles', () => {
    const nuit: WorkingRange[] = [{ weekday: 7, startTime: '01:00', endTime: '04:00' }];
    expect(computeDaySlots('2027-10-31', rules({ workingHours: nuit }))).toHaveLength(8);
  });
});

describe('liste des jours', () => {
  it('7 prochains jours travaillés avec de la place, à partir d’aujourd’hui', () => {
    const days = listBookableDays('2026-12-14', rules()); // lundi
    expect(days.map((d) => d.date)).toEqual([
      '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-22', '2026-12-23',
    ]);
  });

  it('saute le jour off et le jour complet', () => {
    const off: Interval = { start: at('2026-12-17', '00:00'), end: at('2026-12-18', '00:00') };
    const complet = [busy('2026-12-16', '10:00', '13:00'), busy('2026-12-16', '14:00', '19:00')];
    const days = listBookableDays('2026-12-14', rules({ busy: [off, ...complet] }));
    expect(days.map((d) => d.date)).toEqual([
      '2026-12-15', '2026-12-18', '2026-12-19', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25',
    ]);
  });

  it('aujourd’hui n’apparaît plus quand il est trop tard', () => {
    const days = listBookableDays(MARDI, rules({ notBefore: at(MARDI, '18:45') }));
    expect(days[0]!.date).toBe('2026-12-16');
  });

  it('enjambe le changement d’heure sans perdre ni doubler de jour', () => {
    const days = listBookableDays('2027-03-25', rules());
    expect(days.map((d) => d.date)).toEqual([
      '2027-03-25', '2027-03-26', '2027-03-27', '2027-03-30', '2027-03-31', '2027-04-01', '2027-04-02',
    ]);
    expect(days[2]!.slots[0]!.toISOString()).toBe('2027-03-27T09:00:00.000Z');
    expect(days[3]!.slots[0]!.toISOString()).toBe('2027-03-30T08:00:00.000Z');
  });

  it('s’arrête à l’horizon de recherche : barber complet = liste vide', () => {
    const toutBloque: Interval = { start: at('2026-12-01', '00:00'), end: at('2027-03-01', '00:00') };
    expect(listBookableDays('2026-12-14', rules({ busy: [toutBloque] }))).toEqual([]);
  });
});

describe('créneaux collés, petits trous et première liste', () => {
  const touching = (over: Partial<SlotRules>) => heures(computeDaySlotDetails(MARDI, rules(over)).filter((s) => s.touching).map((s) => s.start));
  /** Comme chez Karim : grille de 15 min, sa plus courte prestation dure 20 min. */
  const quart = (over: Partial<SlotRules> = {}) => rules({ stepMinutes: 15, minServiceMinutes: 20, ...over });

  it('journée vide : l’ouverture et les deux bords de la pause collent, pas la fermeture', () => {
    expect(touching({})).toEqual(['10:00', '12:30', '14:00']);
  });

  it('autour d’un RDV à une heure quelconque : collé avant et après, arrondi à 5 min', () => {
    const b = [busy(MARDI, '11:07', '11:33')];
    expect(touching({ busy: b })).toEqual(['10:00', '10:35', '11:35', '12:30', '14:00']);
  });

  it('on ne propose pas un créneau qui laisse un trou trop court pour toute prestation', () => {
    const vide = heures(computeDaySlots(MARDI, quart()));
    expect(vide).not.toContain('10:15'); // 15 min perdues avant
    expect(vide).not.toContain('12:15'); // 15 min perdues avant la pause
    expect(vide).toContain('10:30');
    const apres = heures(computeDaySlots(MARDI, quart({ busy: [busy(MARDI, '10:00', '10:30')] })));
    expect(apres[0]).toBe('10:30');
    expect(apres).not.toContain('10:45');
  });

  it('sauf s’il n’y a rien d’autre : la règle ne rend jamais une journée complète', () => {
    // Seul reste 10h-10h40, pour 30 min : 10h laisse 10 min derrière, 10h10 10 min devant.
    const b = [busy(MARDI, '10:40', '19:00')];
    expect(heures(computeDaySlots(MARDI, quart({ busy: b })))).toEqual(['10:00', '10:10']);
  });

  it('isFree : libre ou pas, sans grille ni préférence', () => {
    const r = quart({ busy: [busy(MARDI, '11:00', '11:30')], notBefore: at(MARDI, '10:05') });
    expect(isFree(at(MARDI, '10:20'), r)).toBe(true); // hors grille, et laisse 10 min derrière : libre quand même
    expect(isFree(at(MARDI, '10:45'), r)).toBe(false); // chevauche
    expect(isFree(at(MARDI, '12:45'), r)).toBe(false); // déborde sur la pause
    expect(isFree(at(MARDI, '10:00'), r)).toBe(false); // trop tôt
  });

  it('première liste : 8 heures au plus, les collées et des heures rondes réparties', () => {
    expect(heures(suggestSlots(computeDaySlotDetails(MARDI, quart()), 8))).toEqual([
      '10:00', '11:00', '12:30', '14:00', '15:00', '16:00', '17:00', '18:00',
    ]);
    const peu = computeDaySlotDetails(MARDI, rules({ busy: [busy(MARDI, '10:00', '17:00')] }));
    expect(heures(suggestSlots(peu, 8))).toEqual(['17:00', '17:30', '18:00', '18:30']);
  });
});
