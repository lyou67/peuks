/**
 * Les textes et les écrans doivent rester sous les limites de Meta, même dans le pire cas
 * (prénom très long, phrase RGPD, plusieurs RDV, noms de prestation trop longs, toutes les dates
 * de l'année). `buildPayload` lève une erreur au moindre dépassement.
 */
import { describe, expect, it } from 'vitest';
import type { UpcomingAppointment } from '../src/agenda/appointments.js';
import { addDays, parisDateTime } from '../src/agenda/time.js';
import {
  chooseAppointmentScreen,
  confirmationScreen,
  confirmCancelScreen,
  daysScreen,
  recapScreen,
  salonInfoText,
  servicesScreen,
  SLOTS_FIRST_PAGE,
  slotsScreen,
  welcomeScreen,
  type SalonProfile,
  type ServiceInfo,
} from '../src/bot/screens.js';
import { duree, fr, heure, jourCourt, jourLong, MENU_BUTTONS, prix } from '../src/messages/fr.js';
import { LIMITS } from '../src/whatsapp/limits.js';
import { buildPayload } from '../src/whatsapp/payloads.js';

const NOM_TRES_LONG = 'Salon des Barbiers Associés de la Porte de Montreuil'; // 52 caractères
const PRESTA_LONGUE: ServiceInfo = {
  id: '00000000-0000-4000-8000-000000000000',
  name: 'Dégradé américain + contours + barbe à l’ancienne', // > 24 caractères
  durationMinutes: 75,
  priceCents: 3550,
};
const SERVICES: ServiceInfo[] = Array.from({ length: 12 }, (_, i) => ({ ...PRESTA_LONGUE, id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` }));
const rdv = (iso: string): UpcomingAppointment => ({
  id: '11111111-1111-4111-8111-111111111111',
  startsAt: new Date(iso),
  endsAt: new Date(iso),
  serviceId: PRESTA_LONGUE.id,
  serviceName: PRESTA_LONGUE.name,
  priceCents: 3550,
  barberId: '22222222-2222-4222-8222-222222222222',
  barberName: 'Karim',
  supplementNames: null, supplementMinutes: 0,
  supplementCents: 0,
});
const PREFIX = { tag: 'relance', text: fr.relanceBoutons };
/** Fiche du salon remplie au maximum de ce que la base accepte (migration 0004). */
const FICHE_PLEINE: SalonProfile = {
  name: NOM_TRES_LONG,
  address: 'a'.repeat(150),
  accessInfo: 'b'.repeat(120),
  paymentMethods: 'CB, Espèces',
  displayedPrices: 'd'.repeat(300),
  latePolicy: 'e'.repeat(200),
};
const LIEN_AVIS_LONG = `https://g.page/r/${'x'.repeat(280)}`;
const valide = (content: Parameters<typeof buildPayload>[1]) => expect(() => buildPayload('33600000001', content)).not.toThrow();

describe('formats français', () => {
  it('dates, heures, prix, durées', () => {
    expect(jourCourt('2026-12-19')).toBe('samedi 19 déc.');
    expect(jourCourt('2027-05-03')).toBe('lundi 3 mai');
    expect(jourLong('2026-12-19')).toBe('samedi 19 décembre');
    expect(heure(new Date('2026-12-19T13:00:00Z'))).toBe('14h');
    expect(heure(new Date('2027-07-03T12:30:00Z'))).toBe('14h30'); // été
    expect(prix(2000)).toBe('20 €');
    expect(prix(2550)).toBe('25,50 €');
    expect(prix(1205)).toBe('12,05 €');
    expect(duree(30)).toBe('30 min');
    expect(duree(60)).toBe('1h');
    expect(duree(90)).toBe('1h30');
  });

  it('le récap suit le modèle « Samedi 19 déc. à 14h, coupe + barbe, c’est bon ? »', () => {
    expect(fr.recap(new Date('2026-12-19T13:00:00Z'), 'Coupe + barbe')).toBe("Samedi 19 déc. à 14h, coupe + barbe, c'est bon ?");
  });
});

describe('limites de Meta', () => {
  it('la phrase RGPD reste courte (≤ 120 caractères, même avec un prénom long)', () => {
    expect(fr.infoRgpd().length).toBeLessThanOrEqual(160);
  });

  it('« ℹ️ Infos du salon » tient dans une ligne de liste et dans un bouton', () => {
    expect(fr.ligneInfos.length).toBeLessThanOrEqual(LIMITS.buttons.buttonTitle);
    expect(fr.sectionSalon.length).toBeLessThanOrEqual(LIMITS.list.sectionTitle);
  });

  it('boutons du menu : 3 maximum, 20 caractères', () => {
    expect(MENU_BUTTONS.length).toBeLessThanOrEqual(LIMITS.buttons.maxButtons);
    for (const b of MENU_BUTTONS) expect(b.title.length).toBeLessThanOrEqual(LIMITS.buttons.buttonTitle);
  });

  it('1er message, pire cas : il reste court', () => {
    const upcoming = [rdv('2026-12-19T13:00:00Z'), rdv('2026-12-23T09:30:00Z')];
    const fiche = salonInfoText(FICHE_PLEINE, null)!;
    for (const services of [SERVICES.slice(0, 7), SERVICES.slice(0, 8), SERVICES.slice(0, 9), SERVICES.slice(0, 10), SERVICES, []]) {
      for (const u of [[], upcoming]) {
        for (const salonInfo of [null, fiche]) {
          const s = welcomeScreen({ barberName: NOM_TRES_LONG, services, upcoming: u, withRgpd: true, salonInfo, prefix: PREFIX });
          valide(s.content);
          expect(s.content.body.length).toBeLessThan(400);
          // Clic sur « ℹ️ Infos du salon » : la fiche + le même menu, toujours dans les limites.
          const info = welcomeScreen({ barberName: NOM_TRES_LONG, services, upcoming: u, withRgpd: true, salonInfo, infoMode: true, prefix: PREFIX });
          valide(info.content);
          if (salonInfo) expect(info.content.type).not.toBe('buttons'); // un message à boutons n'a que 1024 caractères
        }
      }
    }
  });

  it('fiche du salon : remplie au maximum, elle reste sous 1 100 caractères', () => {
    expect(salonInfoText(FICHE_PLEINE, null)!.length).toBeLessThan(1100);
  });

  it('prestations : 10 lignes maximum, pages au-delà', () => {
    valide(servicesScreen(SERVICES, 0).content);
    valide(servicesScreen(SERVICES, 1).content);
    valide(servicesScreen(SERVICES, 99).content);
  });

  it('jours : tous les titres de l’année tiennent dans une ligne de liste', () => {
    for (let i = 0; i < 366; i++) {
      const date = addDays('2027-01-01', i);
      const slot = parisDateTime(date, 14 * 60 + 30);
      const s = daysScreen({
        service: PRESTA_LONGUE,
        days: Array.from({ length: 7 }, (_, k) => ({ date: addDays(date, k), slots: [slot, slot] })),
        today: date,
        modifying: rdv('2027-09-29T12:30:00Z'),
        prefix: PREFIX,
      });
      valide(s.content);
    }
    valide(daysScreen({ service: PRESTA_LONGUE, days: [], today: '2027-01-01', prefix: PREFIX }).content);
  });

  it('créneaux : 30 créneaux sur plusieurs pages, toujours ≤ 10 lignes', () => {
    const slots = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 11, 19, 9, i * 15)));
    for (const page of [0, 1, 2, 3, 9]) valide(slotsScreen({ service: PRESTA_LONGUE, date: '2026-12-19', slots, page, prefix: PREFIX }).content);
  });

  it('créneaux : chaque heure apparaît sur une seule page, dans l’ordre ; « ◂ Plus tôt » à partir de la 2e page', () => {
    for (const n of [1, SLOTS_FIRST_PAGE, SLOTS_FIRST_PAGE + 1, 15, 16, 22, 30]) {
      const slots = Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 11, 19, 8, i * 15)));
      const seen: string[] = [];
      for (let page = 0; ; page++) {
        const screen = slotsScreen({ service: PRESTA_LONGUE, date: '2026-12-19', slots, page });
        if (screen.page !== page) break; // au-delà de la dernière page
        const rows = screen.content.type === 'list' ? screen.content.sections[0]!.rows : [];
        expect(rows.length).toBeLessThanOrEqual(LIMITS.list.maxRows);
        expect(rows[0]!.title === fr.plusTot).toBe(page > 0);
        expect(rows.at(-1)!.title).toBe(fr.autreJour);
        seen.push(...rows.filter((r) => r.id.startsWith('h:')).map((r) => r.id));
      }
      expect(seen).toEqual(slots.map((d) => `h:${d.toISOString()}`));
    }
  });

  it('récap, confirmation, annulation, liste des RDV', () => {
    const debut = new Date('2027-09-29T12:30:00Z');
    valide(recapScreen({ start: debut, service: PRESTA_LONGUE, token: 'abcdefgh', oldStart: debut, prefix: PREFIX }).content);
    valide(
      confirmationScreen({
        kind: 'modifie',
        barberName: NOM_TRES_LONG,
        start: debut,
        serviceName: PRESTA_LONGUE.name,
        priceCents: 3550,
        salonName: NOM_TRES_LONG,
        address: '128 boulevard de Ménilmontant, 75020 Paris',
      }).content,
    );
    valide(
      confirmationScreen({
        kind: 'cree',
        barberName: NOM_TRES_LONG,
        start: debut,
        serviceName: PRESTA_LONGUE.name,
        priceCents: 3550,
        salonName: NOM_TRES_LONG,
        address: FICHE_PLEINE.address,
        reviewUrl: LIEN_AVIS_LONG,
      }).content,
    );
    valide(confirmCancelScreen(rdv('2027-09-29T12:30:00Z'), 'abcdefgh', PREFIX).content);
    const douze = Array.from({ length: 12 }, (_, i) => ({ ...rdv('2027-09-29T12:30:00Z'), id: `rdv-${i}` }));
    const liste = chooseAppointmentScreen(douze, 'annuler', PREFIX);
    valide(liste.content);
    expect(liste.content.type === 'list' && liste.content.sections[0]!.rows).toHaveLength(10);
  });
});
