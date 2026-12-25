/** Le formulaire WhatsApp branché sur le vrai bot : 2 messages, vrai agenda. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { asc } from 'drizzle-orm';
import { parisDateTime } from '../src/agenda/time.js';
import { appointments, barbers, clientDurations, clients, flowSessions, outboundMessages, salons, services, supplements, timeBlocks, waitlistEntries, whatsappNumbers, workingHours } from '../src/db/schema.js';
import { createFormSession, prefilledForm } from '../src/flows/session.js';
import { manageIntent } from '../src/bot/flow.js';
import { fr } from '../src/messages/fr.js';
import { createHarness, eq, type Harness } from './harness.js';

const SAMI = '33600000001';
const NORA = '33600000002';
const MARDI = '2026-12-15';
const MERCREDI = '2026-12-16';
const VENDREDI = '2026-12-18';
const at = (time: string, date = MARDI) => {
  const [h, m] = time.split(':').map(Number);
  return parisDateTime(date, h! * 60 + m!);
};
const iso = (time: string, date = MARDI) => at(time, date).toISOString();
type Data = Record<string, any>;
const heures = (d: Data): string[] => [1, 2, 3, 4, 5, 6].filter((g) => d[`bloc${g}`]).flatMap((g) => d[`heures${g}`].map((x: Data) => x.title));
const jours = (d: Data): string[] => d.jours.map((x: Data) => x.title);

let h: Harness;
let sami: ReturnType<Harness['client']>;
async function setup(opts: Parameters<typeof createHarness>[0] = {}) {
  await h?.close();
  h = await createHarness({ form: true, ...opts });
  sami = h.client(SAMI);
}
beforeEach(() => setup());
afterEach(() => h.close());

const karimServices = () => h.db.select().from(services).where(eq(services.barberId, h.karim.barber.id)).orderBy(asc(services.sortOrder));
const service = async (name = 'Coupe') => (await karimServices()).find((s) => s.name === name)!;
const sessions = () => h.db.select().from(flowSessions).orderBy(asc(flowSessions.createdAt));

/** Écrit « Salut », remplit tout, confirme. */
async function reserver(c = sami, heure = iso('14:00'), extra: object = {}) {
  await c.texte('Salut');
  const f = h.formulaire(c);
  await f.ouvrir();
  await f.etape('prestation', { prestation: (await service()).id, ...extra });
  await f.etape('heure', { heure1: [heure] });
  const fin = await f.etape('confirmer');
  return { f, fin };
}

/** Un 2e barber au salon, avec la même coupe. */
async function collegue(opts: { status?: 'salarie' | 'loueur'; phone?: string; report?: boolean } = {}) {
  const [yanis] = await h.db.insert(barbers).values({ salonId: h.karim.salon.id, firstName: 'Yanis', status: opts.status ?? 'salarie', colleagueReceiveEnabled: true }).returning();
  const [coupe] = await h.db.insert(services).values({ barberId: yanis!.id, name: 'Coupe', durationMinutes: 30, priceCents: 1800 }).returning();
  await h.db.insert(workingHours).values([1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ barberId: yanis!.id, weekday, startTime: '10:00', endTime: '18:00' })));
  if (opts.phone) await h.db.insert(whatsappNumbers).values({ phoneNumberId: opts.phone, displayPhoneNumber: '+33 7 00 00 00 99', barberId: yanis!.id, kind: 'test' });
  if (opts.report) await h.db.update(salons).set({ colleagueReferralEnabled: true });
  return { yanis: yanis!, coupe: coupe! };
}
const numeroDeSalon = () => h.db.update(whatsappNumbers).set({ barberId: null, salonId: h.karim.salon.id }).where(eq(whatsappNumbers.id, h.karim.number.id));
const complet = (date: string) => h.db.insert(timeBlocks).values({ barberId: h.karim.barber.id, startsAt: at('13:00', date), endsAt: at('19:00', date), kind: 'bloque' });

describe('réserver', () => {
  it('2 messages en tout : le bouton, puis « C’est calé »', async () => {
    const { fin } = await reserver();
    expect(fin.screen).toBe('SUCCESS');
    // LA règle du lot : jamais plus de 2 messages pour une réservation.
    expect(sami.sent().length).toBeLessThanOrEqual(2);
    expect(sami.sent()).toHaveLength(2);
    expect(sami.body()).toContain("C'est calé avec Karim ✅");
    const [rdv] = await h.appointmentsOf(SAMI);
    expect(rdv).toMatchObject({ startsAt: at('14:00'), status: 'confirme', source: 'bot' });
    // Rattachés au RDV, pour le coût par RDV.
    const out = await h.db.select().from(outboundMessages);
    expect(out.every((m) => m.appointmentId === rdv!.id)).toBe(true);
    expect((await h.jobsOf('rappel_veille')).length).toBe(1);
  });

  it('message 1 : salutation miroir, bouton, secours, information RGPD une seule fois', async () => {
    await sami.texte('Salam');
    const m = (sami.last() as Data).interactive;
    expect(m.type).toBe('flow');
    expect(m.body.text).toContain('Salam 👋');
    expect(m.body.text).toContain('SUPPRIMER');
    expect(m.footer.text).toBe('Ça ne s’ouvre pas ? Écris BOUTONS');
    expect(m.action.parameters).toMatchObject({ flow_id: 'flow1', flow_cta: 'Prendre RDV', flow_action: 'data_exchange' });
    expect(m.action.parameters.mode).toBeUndefined();
    await sami.texte('coucou les gars');
    expect(sami.body()).not.toContain('SUPPRIMER');
  });

  it('barber seul : pas de question « Avec qui ? », la durée du client reste invisible', async () => {
    const coupe = await service();
    await sami.texte('Salut');
    const c = await h.clientRow(SAMI);
    await h.db.insert(clientDurations).values({ clientId: c.id, serviceId: coupe.id, minutes: coupe.durationMinutes + 15 });
    const f = h.formulaire(sami);
    const first = await f.ouvrir();
    expect(first.screen).toBe('RESERVER');
    expect(first.data.plusieurs_barbers).toBe(false);
    await f.etape('prestation', { prestation: coupe.id });
    const recap = await f.etape('heure', { heure1: [iso('14:00')] });
    expect(recap.data.recap).toContain(`**${coupe.durationMinutes} min**`);
    await f.etape('confirmer');
    const [rdv] = await h.appointmentsOf(SAMI);
    expect((rdv!.endsAt.getTime() - rdv!.startsAt.getTime()) / 60_000).toBe(coupe.durationMinutes + 15);
  });

  it('suppléments : durée et prix ajoutés, écrits sur le RDV, dits dans « C’est calé »', async () => {
    const coupe = await service();
    const [sup] = await h.db.insert(supplements).values({ barberId: h.karim.barber.id, name: 'Contours', durationMinutes: 10, priceCents: 500 }).returning();
    await reserver(sami, iso('14:00'), { supplements: [sup!.id] });
    const [rdv] = await h.appointmentsOf(SAMI);
    expect(rdv).toMatchObject({ supplementNames: 'Contours', supplementMinutes: 10, supplementCents: 500, priceCents: coupe.priceCents + 500 });
    expect(sami.body()).toContain('Coupe + Contours');
  });

  it('un choix truqué (supplément ou barber d’un autre salon) est ignoré', async () => {
    await reserver(sami, iso('14:00'), { barber: '00000000-0000-4000-8000-000000000000', supplements: ['00000000-0000-4000-8000-000000000000'] });
    expect((await h.appointmentsOf(SAMI))[0]).toMatchObject({ barberId: h.karim.barber.id, supplementNames: null });
  });

  it('une heure impossible (fermé, trop tôt) n’est jamais réservée', async () => {
    await sami.texte('Salut');
    const f = h.formulaire(sami);
    await f.ouvrir();
    await f.etape('prestation', { prestation: (await service()).id });
    for (const faux of [iso('13:15'), iso('03:00'), iso('10:00', '2026-12-13'), 'nimporte']) {
      const r = await f.etape('heure', { heure1: [faux] });
      expect(r.screen).toBe('HORAIRE');
      expect(r.data.error_message).toBe(fr.formulaire.vientDEtrePris);
    }
    expect((await f.etape('confirmer')).screen).toBe('HORAIRE');
    expect(await h.appointmentsOf(SAMI)).toHaveLength(0);
  });
});

describe('habitué', () => {
  it('« Comme d’habitude ? » → l’heure → le récap, toujours 2 messages', async () => {
    const [sup] = await h.db.insert(supplements).values({ barberId: h.karim.barber.id, name: 'Contours', durationMinutes: 10, priceCents: 500 }).returning();
    await reserver(sami, iso('14:00'), { supplements: [sup!.id] });
    await h.at(at('09:00', VENDREDI));
    const avant = sami.sent().length;
    await sami.texte('Salut');
    const f = h.formulaire(sami);
    const accueil = await f.ouvrir();
    expect(accueil.screen).toBe('ACCUEIL');
    expect(accueil.data.question).toBe('Comme d’habitude ?');
    expect(accueil.data.choix[0].description).toMatch(/^Coupe \+ Contours avec Karim · /);
    expect((await f.etape('accueil', { choix: 'habitude' })).screen).toBe('HORAIRE');
    expect((await f.etape('heure', { heure1: [iso('15:00', VENDREDI)] })).data.recap).toContain('Coupe + Contours');
    await f.etape('confirmer');
    expect(sami.sent().length - avant).toBe(2);
    expect(await h.appointmentsOf(SAMI)).toHaveLength(2);
  });

  it('« Non, autre chose » : tout l’écran de réservation', async () => {
    await reserver();
    await h.at(at('09:00', VENDREDI));
    await sami.texte('Salut');
    const f = h.formulaire(sami);
    await f.ouvrir();
    expect((await f.etape('accueil', { choix: 'reserver' })).screen).toBe('RESERVER');
  });
});

describe('au « Confirmer »', () => {
  async function presqueFini(c: typeof sami, heure = iso('14:00')) {
    await c.texte('Salut');
    const f = h.formulaire(c);
    await f.ouvrir();
    await f.etape('prestation', { prestation: (await service()).id });
    expect((await f.etape('heure', { heure1: [heure] })).screen).toBe('RECAP');
    return f;
  }

  it('créneau pris entre-temps : le formulaire en propose d’autres, et on finit normalement', async () => {
    const f = await presqueFini(sami);
    await reserver(h.client(NORA, 'Nora'));
    const r = await f.etape('confirmer');
    expect(r.screen).toBe('HORAIRE');
    expect(r.data.error_message).toBe('Ce créneau vient d’être pris. Choisis-en un autre.');
    expect(heures(r.data)).not.toContain('14h');
    await f.etape('heure', { heure1: [iso('15:00')] });
    expect((await f.etape('confirmer')).screen).toBe('SUCCESS');
    expect(sami.sent()).toHaveLength(2);
  });

  it('double appui, même en même temps : un seul RDV, un seul message', async () => {
    const f = await presqueFini(sami);
    const confirmer = () => f.call({ action: 'data_exchange', data: { etape: 'confirmer' } });
    const both = await Promise.all([confirmer(), confirmer()]);
    expect(both.map((r) => r.body?.screen)).toEqual(['SUCCESS', 'SUCCESS']);
    expect((await confirmer()).body?.screen).toBe('SUCCESS');
    await h.run();
    expect(await h.appointmentsOf(SAMI)).toHaveLength(1);
    expect(sami.sent()).toHaveLength(2);
  });

  it('deux clients sur la même heure en même temps : un seul l’a', async () => {
    const nora = h.client(NORA, 'Nora');
    const [a, b] = [await presqueFini(sami), await presqueFini(nora)];
    const confirmer = (f: typeof a) => f.call({ action: 'data_exchange', data: { etape: 'confirmer' } });
    const r = await Promise.all([confirmer(a), confirmer(b)]);
    expect(r.map((x) => x.body?.screen).sort()).toEqual(['HORAIRE', 'SUCCESS']);
    expect((await h.db.select().from(appointments)).filter((x) => x.startsAt.getTime() === at('14:00').getTime())).toHaveLength(1);
  });

  it('« C’est calé » refusé par Meta : réessayé, sans doublon', async () => {
    const f = await presqueFini(sami);
    h.meta.failNextSend('131000');
    await f.etape('confirmer');
    expect(sami.sent()).toHaveLength(1);
    await h.at(new Date(h.now.getTime() + 61_000));
    expect(sami.sent()).toHaveLength(2);
    expect(await h.appointmentsOf(SAMI)).toHaveLength(1);
  });
});

describe('modifier, annuler, retard', () => {
  it('a déjà un RDV : rappelé dans le message 1, et le formulaire propose tout', async () => {
    await reserver();
    await sami.texte('Salut');
    expect(sami.body()).toContain('Tu as déjà un RDV mardi 15 déc. à 14h');
    const f = h.formulaire(sami);
    expect(f.bouton).toBe('Mon RDV');
    const { data } = await f.ouvrir();
    expect(data.choix.map((c: Data) => c.title)).toEqual(['Déplacer mon RDV', 'Annuler mon RDV', 'Un RDV comme d’habitude', 'Prendre un RDV']);
  });

  it('« déplacer » : directement sur les heures, le MÊME RDV est déplacé, l’ancienne place libérée', async () => {
    await reserver();
    const [avant] = await h.appointmentsOf(SAMI);
    const n = sami.sent().length;
    await sami.texte('Déplacer mon RDV');
    const f = h.formulaire(sami);
    const r = await f.ouvrir();
    expect(r.screen).toBe('HORAIRE');
    expect(r.data.note).toContain('Ton RDV actuel : mardi 15 déc. à 14h');
    const recap = await f.etape('heure', { heure1: [iso('16:00')] });
    expect(recap.data.recap).toContain('au lieu de mardi 15 déc. à 14h');
    await f.etape('confirmer');
    const rdvs = await h.appointmentsOf(SAMI);
    expect(rdvs).toHaveLength(1);
    expect(rdvs[0]).toMatchObject({ id: avant!.id, startsAt: at('16:00') });
    expect(sami.sent().length - n).toBe(2);
    expect(sami.body()).toContain("C'est changé");
    expect((await h.jobsOf('creneau_libere')).length + (await h.jobsOf('place_liberee')).length).toBeGreaterThan(0);
  });

  it('« annuler » : un écran, un appui, le RDV est annulé', async () => {
    await reserver();
    await sami.texte('Annuler');
    const f = h.formulaire(sami);
    const r = await f.ouvrir();
    expect(r.screen).toBe('ANNULER');
    expect(r.data.rdv).toBe('Mardi 15 déc. à 14h, coupe avec Karim');
    await f.etape('annuler');
    expect((await h.appointmentsOf(SAMI))[0]).toMatchObject({ status: 'annule', cancelledBy: 'client' });
    expect(sami.body()).toContain("C'est annulé ✅");
    // Le même formulaire ne sert plus.
    expect((await f.call({ action: 'INIT' })).status).toBe(427);
  });

  it('« J’annule » d’un rappel garde son message « C’est annulé ✅ », sans formulaire', async () => {
    await reserver();
    const [rdv] = await h.appointmentsOf(SAMI);
    const { REMINDER_IDS } = await import('../src/reminders/ids.js');
    await sami.pressId(`${REMINDER_IDS.annule}${rdv!.id}:${rdv!.startsAt.getTime()}`);
    expect(sami.body()).toContain("C'est annulé ✅");
    expect((await h.appointmentsOf(SAMI))[0]!.status).toBe('annule');
  });

  it('retard : le barber est prévenu, le client reçoit « C’est noté »', async () => {
    await reserver();
    h.setNow(at('13:40'));
    await sami.texte("j'ai du retard");
    const f = h.formulaire(sami);
    expect((await f.ouvrir()).screen).toBe('RETARD');
    await f.etape('retard', { minutes: '10' });
    expect((await h.appointmentsOf(SAMI))[0]!.clientLateMinutes).toBe(10);
    expect(sami.body()).toBe(fr.retardClient.note);
    expect(await h.jobsOf('retard_client_barber')).toHaveLength(1);
  });

  it('le RDV annulé par le barber pendant que le formulaire est ouvert : plus valable, rien d’écrit', async () => {
    await reserver();
    await sami.texte('Déplacer');
    const f = h.formulaire(sami);
    await f.ouvrir();
    await h.db.update(appointments).set({ status: 'annule', cancelledBy: 'barber', cancelledAt: h.now });
    expect((await f.call({ action: 'data_exchange', data: { etape: 'heure', heure1: [iso('16:00')] } })).status).toBe(427);
  });

  it('mots reconnus', () => {
    for (const x of ['annuler', 'Annule', "J'annule", 'je veux annuler mon rdv', 'ANNULER LE RENDEZ-VOUS']) expect(manageIntent(x)).toBe('annuler');
    for (const x of ['déplacer', 'Reporter mon RDV', 'je peux décaler ?', 'changer d’heure']) expect(manageIntent(x)).toBe('modifier');
    for (const x of ['salut', 'annule pas stp', 'tu peux changer ma couleur']) expect(manageIntent(x)).toBeNull();
  });
});

describe('barber complet', () => {
  it('jour complet : cliquable, mène à la liste d’attente', async () => {
    await h.db.insert(timeBlocks).values({ barberId: h.karim.barber.id, startsAt: at('10:00', VENDREDI), endsAt: at('10:05', VENDREDI), kind: 'bloque' });
    // On remplit vendredi avec de vrais RDV.
    const coupe = await service();
    await h.db.insert(appointments).values(
      [['10:05', '13:00'], ['14:00', '19:00']].map(([a, b]) => ({
        barberId: h.karim.barber.id, serviceId: coupe.id, startsAt: at(a!, VENDREDI), endsAt: at(b!, VENDREDI), status: 'confirme' as const, source: 'barber' as const, priceCents: 0, manualFirstName: 'X',
      })),
    );
    await sami.texte('Salut');
    const f = h.formulaire(sami);
    await f.ouvrir();
    const r = await f.etape('prestation', { prestation: coupe.id });
    expect(jours(r.data)).toContain('Ven. 18 · complet');
    const attente = await f.etape('jour', { jour: [...r.data.jour, VENDREDI] });
    expect(attente.screen).toBe('ATTENTE');
    expect(attente.data).toMatchObject({ a_collegue1: false, a_tous: false });
    expect((await f.retour()).data.jour).toEqual(r.data.jour);
    await f.etape('jour', { jour: [...r.data.jour, VENDREDI] });
    await f.etape('attente', { plage: 'soir' });
    const [entry] = await h.db.select().from(waitlistEntries);
    expect(entry).toMatchObject({ barberId: h.karim.barber.id, serviceId: coupe.id });
    expect(sami.body()).toContain('Karim');
    expect(sami.sent()).toHaveLength(2);
  });

  async function vendrediComplet() {
    const coupe = await service();
    await h.db.insert(appointments).values(
      [['10:00', '13:00'], ['14:00', '19:00']].map(([a, b]) => ({
        barberId: h.karim.barber.id, serviceId: coupe.id, startsAt: at(a!, VENDREDI), endsAt: at(b!, VENDREDI), status: 'confirme' as const, source: 'barber' as const, priceCents: 0, manualFirstName: 'X',
      })),
    );
    await sami.texte('Salut');
    const f = h.formulaire(sami);
    await f.ouvrir();
    const r = await f.etape('prestation', { prestation: coupe.id });
    return { f, attente: await f.etape('jour', { jour: [...r.data.jour, VENDREDI] }) };
  }

  it('collègue sur le même numéro : réservé chez lui, « reporté depuis Karim »', async () => {
    const { yanis, coupe } = await collegue({ report: true });
    const { f, attente } = await vendrediComplet();
    expect(attente.data).toMatchObject({ a_collegue1: true, lien_collegue1: 'Voir avec Yanis', a_tous: true });
    const chezYanis = await f.etape('collegue', { barber: yanis.id });
    expect(chezYanis.screen).toBe('HORAIRE');
    expect(chezYanis.data.note).toContain('Avec Yanis');
    expect(chezYanis.data.jour).toEqual([VENDREDI]);
    await f.etape('heure', { heure1: [iso('11:00', VENDREDI)] });
    await f.etape('confirmer');
    expect((await h.appointmentsOf(SAMI))[0]).toMatchObject({
      barberId: yanis.id, serviceId: coupe.id, priceCents: 1800, source: 'report_collegue', referredFromBarberId: h.karim.barber.id,
    });
    expect(sami.sent()).toHaveLength(2);
  });

  it('collègue sur un autre numéro : un lien pour lui écrire, aucun RDV créé', async () => {
    const { yanis } = await collegue({ report: true, phone: '222222222' });
    const { f } = await vendrediComplet();
    await f.etape('collegue', { barber: yanis.id });
    await f.etape('heure', { heure1: [iso('11:00', VENDREDI)] });
    await f.etape('confirmer');
    expect(await h.appointmentsOf(SAMI)).toHaveLength(0);
    expect((sami.last() as Data).interactive.action.parameters.url).toMatch(/^https:\/\/wa\.me\/33700000099\?text=RDV-/);
  });

  it('report coupé : le collègue n’est ni proposé ni accepté', async () => {
    const { yanis } = await collegue();
    const { f, attente } = await vendrediComplet();
    expect(attente.data.a_collegue1).toBe(false);
    const r = await f.etape('collegue', { barber: yanis.id });
    expect(r.data.note ?? '').not.toContain('Yanis');
  });
});

describe('numéro de salon', () => {
  it('« Avec qui ? » et « Peu importe » : l’heure est attribuée à un barber libre', async () => {
    const { yanis } = await collegue();
    await numeroDeSalon();
    await complet(MARDI);
    await sami.texte('Salut');
    const f = h.formulaire(sami);
    const r = await f.ouvrir();
    expect(r.data.barbers.map((b: Data) => b.title)).toEqual(['Karim', 'Yanis', 'Peu importe']);
    const tous = await f.etape('barber', { barber: 'tous', prestation: r.data.prestation });
    expect(tous.data.prestations.find((p: Data) => p.title === 'Coupe').metadata).toBe('dès 18 €');
    await f.etape('prestation', { barber: 'tous', prestation: tous.data.prestations.find((p: Data) => p.title === 'Coupe').id });
    const recap = await f.etape('heure', { heure1: [iso('14:00')] });
    expect(recap.data.recap).toContain('**Yanis**');
    await f.etape('confirmer');
    expect((await h.appointmentsOf(SAMI))[0]!.barberId).toBe(yanis.id);
  });

  it('un loueur n’est jamais proposé sur le numéro du salon', async () => {
    await collegue({ status: 'loueur', phone: '222222222' });
    await numeroDeSalon();
    await sami.texte('Salut');
    expect((await h.formulaire(sami).ouvrir()).data.plusieurs_barbers).toBe(false);
  });
});

describe('formulaire déjà rempli (pour l’IA)', () => {
  const ouvrir = async (p: Parameters<typeof prefilledForm>[0]) => {
    await sami.texte('Salut');
    const c = await h.clientRow(SAMI);
    const { token } = await createFormSession(h.db, { numberId: h.karim.number.id, clientId: c.id, state: prefilledForm(p), now: h.now });
    return (await h.callForm({ action: 'INIT', flow_token: token })).body!;
  };
  it('barber, prestation et jour : directement les heures de ce jour', async () => {
    const r = await ouvrir({ barberId: h.karim.barber.id, serviceId: (await service()).id, day: MERCREDI });
    expect(r.screen).toBe('HORAIRE');
    expect(r.data.jour).toEqual([MERCREDI]);
  });
  it('jour sans place : le premier jour libre ; valeurs périmées : le premier écran', async () => {
    const r = await ouvrir({ barberId: h.karim.barber.id, serviceId: (await service()).id, day: '2026-12-13' });
    expect(r.data.jour).toEqual([MARDI]);
    expect((await ouvrir({ barberId: h.karim.barber.id, serviceId: '00000000-0000-4000-8000-000000000000' })).screen).toBe('RESERVER');
    expect((await ouvrir({ barberId: h.karim.barber.id })).screen).toBe('RESERVER');
  });
});

