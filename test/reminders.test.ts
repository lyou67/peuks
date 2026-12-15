/**
 * Rappel de la veille, message de 10h, compteurs (honoré, lapin, annulation tardive), de bout en bout.
 *
 * Karim : mardi 15 déc. 2026 14h = RDV de test. Le « lundi 14 à 9h » est l'heure de la réservation.
 * Heures en UTC dans les tests (hiver : Paris = UTC+1).
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appointments, clients, jobs, outboundMessages, salons, waitlistEntries } from '../src/db/schema.js';
import { declareImprevu, markImprevuNotified, setAttendance } from '../src/agenda/day.js';
import { createHarness, type Harness } from './harness.js';

const SAMI = '33600000001';
const LUNDI_18H = '2026-12-14T17:00:00Z';
const MARDI_8H = '2026-12-15T07:00:00Z';
const MARDI_10H = '2026-12-15T09:00:00Z';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await h.close();
});

const setClient = (waId: string, patch: Partial<typeof clients.$inferInsert>) => h.db.update(clients).set(patch).where(eq(clients.waId, waId));
const rappels = () => h.outboundOf('rappel');

describe('rappel de la veille : envoi', () => {
  it('planifié la veille à 18h ; fenêtre ouverte → message libre avec [Je viens] [J’annule], RDV « non confirmé »', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    const planned = await h.jobsOf('rappel_veille');
    expect(planned).toHaveLength(1);
    expect(planned[0]!.runAt.toISOString()).toBe(LUNDI_18H.replace('Z', '.000Z'));

    await h.at(LUNDI_18H);
    expect(sami.titles()).toEqual(['Je viens', "J'annule"]);
    expect(sami.body()).toBe('Rappel : RDV demain à 14h avec Karim (coupe). Tu viens ?');
    const [msg] = await rappels();
    expect(msg).toMatchObject({ type: 'buttons', category: 'service', status: 'sent' });
    const [appt] = await h.appointmentsOf(SAMI);
    expect(appt!.status).toBe('non_confirme');
    expect((await h.jobsOf('rappel_veille'))[0]!.status).toBe('fait');
  });

  it('fenêtre fermée → modèle peuks_rappel_veille (payant, utility) avec les mêmes boutons', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.closeWindow(SAMI);
    await h.at(LUNDI_18H);
    const sent = sami.last();
    expect(sent.type).toBe('template');
    expect((sent.template as { name: string }).name).toBe('peuks_rappel_veille');
    const [msg] = await rappels();
    expect(msg).toMatchObject({ type: 'template', category: 'utility' });
    expect(sami.titles()).toEqual(['Je viens', "J'annule"]);
  });

  it('« Je viens » → RDV confirmé, AUCUN message de réponse (bouton de modèle ou message libre)', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.closeWindow(SAMI);
    await h.at(LUNDI_18H);
    const before = h.meta.sent.length;
    await sami.choix('Je viens');
    expect(h.meta.sent).toHaveLength(before);
    const [appt] = await h.appointmentsOf(SAMI);
    expect(appt!.status).toBe('confirme');
  });

  it('« J’annule » → RDV annulé, « C’est annulé ✅ », créneau proposé à la liste d’attente ; pas une annulation tardive la veille', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.at(LUNDI_18H);
    await sami.choix("J'annule");
    const [appt] = await h.appointmentsOf(SAMI);
    expect(appt).toMatchObject({ status: 'annule', cancelledBy: 'client' });
    expect(sami.body()).toContain("C'est annulé ✅");
    expect((await h.clientRow(SAMI)).lateCancelCount).toBe(0);
    expect(await h.jobsOf('place_liberee')).toHaveLength(1);
  });

  it('« J’annule » à moins de 3 h du RDV = annulation tardive (compteur du client)', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.at(LUNDI_18H);
    h.setNow('2026-12-15T11:30:00Z'); // 12h30 Paris, RDV à 14h : 1h30 avant
    await sami.choix("J'annule", sami.sent().find((p) => (p.interactive as { body?: { text: string } } | undefined)?.body?.text.startsWith('Rappel')));
    expect((await h.clientRow(SAMI)).lateCancelCount).toBe(1);
  });

  it('pas de réponse → la place est GARDÉE (RDV non confirmé, jamais annulé)', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.at(LUNDI_18H);
    await h.at(MARDI_10H);
    await h.at('2026-12-15T13:30:00Z');
    const [appt] = await h.appointmentsOf(SAMI);
    expect(appt!.status).toBe('non_confirme');
  });

  it('un RDV pris APRÈS l’heure d’envoi du rappel n’en reçoit pas', async () => {
    h.setNow('2026-12-14T18:30:00Z'); // lundi 19h30
    const sami = h.client(SAMI);
    await h.reserver(sami);
    expect(await h.jobsOf('rappel_veille')).toHaveLength(0);
    await h.at('2026-12-15T10:00:00Z');
    expect(await rappels()).toHaveLength(0);
  });

  it('plus un rappel « demain » qui part en retard (serveur en panne) : il est ignoré', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.at('2026-12-15T08:00:00Z'); // mardi 9h : ce n'est plus la veille
    expect(await rappels()).toHaveLength(0);
    expect((await h.jobsOf('rappel_veille'))[0]!.status).toBe('ignore');
  });
});

describe('rappel de la veille : éligibilité évaluée à l’ENVOI', () => {
  it('la tâche est toujours planifiée, même pour un habitué un mardi ; elle est « ignorée » à l’envoi', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    expect(await h.jobsOf('rappel_veille')).toHaveLength(1);
    await setClient(SAMI, { honoredCount: 5, lateCancelCount: 0 });
    await h.at(LUNDI_18H);
    expect(await rappels()).toHaveLength(0);
    expect((await h.jobsOf('rappel_veille'))[0]!.status).toBe('ignore');
    const [appt] = await h.appointmentsOf(SAMI);
    expect(appt!.status).toBe('confirme'); // pas de rappel = reste confirmé
  });

  it('un client devenu habitué ENTRE la planification et l’envoi n’a plus de rappel', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami); // nouveau client à la réservation
    await setClient(SAMI, { honoredCount: 5 });
    await h.at(LUNDI_18H);
    expect(await rappels()).toHaveLength(0);
  });

  it('habitué fiable le samedi : rappel quand même', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami, 'Coupe', 'Samedi 19 déc.', '10h');
    await setClient(SAMI, { honoredCount: 8 });
    await h.at('2026-12-18T17:00:00Z'); // vendredi 18h
    expect(await rappels()).toHaveLength(1);
  });

  it('habitué fiable un mardi MAIS créneau très demandé (liste d’attente non vide sur la plage) : rappel', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await setClient(SAMI, { honoredCount: 5 });
    const [autre] = await h.db.insert(clients).values({ whatsappNumberId: h.karim.number.id, waId: '33600000077', firstName: 'Léa' }).returning();
    await h.db.insert(waitlistEntries).values({
      clientId: autre!.id,
      salonId: h.karim.salon.id,
      barberId: null, // « peu importe le barber »
      wantedFrom: new Date('2026-12-15T11:00:00Z'),
      wantedTo: new Date('2026-12-15T16:00:00Z'),
      expiresAt: new Date('2026-12-15T16:00:00Z'),
    });
    await h.at(LUNDI_18H);
    expect(await rappels()).toHaveLength(1);
  });

  it('une liste d’attente sur une AUTRE plage (matin) ne rend pas le créneau de 14h « très demandé »', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await setClient(SAMI, { honoredCount: 5 });
    const [autre] = await h.db.insert(clients).values({ whatsappNumberId: h.karim.number.id, waId: '33600000077', firstName: 'Léa' }).returning();
    await h.db.insert(waitlistEntries).values({
      clientId: autre!.id,
      salonId: h.karim.salon.id,
      barberId: h.karim.barber.id,
      wantedFrom: new Date('2026-12-14T23:00:00Z'),
      wantedTo: new Date('2026-12-15T11:00:00Z'),
      expiresAt: new Date('2026-12-15T11:00:00Z'),
    });
    await h.at(LUNDI_18H);
    expect(await rappels()).toHaveLength(0);
  });

  it('le salon peut forcer le rappel pour tout le monde', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await setClient(SAMI, { honoredCount: 5 });
    await h.db.update(salons).set({ remindEveryone: true }).where(eq(salons.id, h.karim.salon.id));
    await h.at(LUNDI_18H);
    expect(await rappels()).toHaveLength(1);
  });

  it('heure d’envoi réglable par salon', async () => {
    await h.db.update(salons).set({ reminderTime: '19:30' }).where(eq(salons.id, h.karim.salon.id));
    const sami = h.client(SAMI);
    await h.reserver(sami);
    expect((await h.jobsOf('rappel_veille'))[0]!.runAt.toISOString()).toBe('2026-12-14T18:30:00.000Z');
    await h.at(LUNDI_18H);
    expect(await rappels()).toHaveLength(0);
    await h.at('2026-12-14T18:30:00Z');
    expect(await rappels()).toHaveLength(1);
  });
});

describe('RDV modifié ou annulé après la planification', () => {
  it('modifié : l’ancien rappel est ignoré, un nouveau est planifié pour la veille du nouveau RDV', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await sami.texte('Salut');
    await sami.choix('Modifier mon RDV');
    await sami.choix('Mercredi 16 déc.');
    await sami.choix('11h');
    await sami.choix('Oui');
    const [appt] = await h.appointmentsOf(SAMI);
    expect(appt!.startsAt.toISOString()).toBe('2026-12-16T10:00:00.000Z');

    const planned = await h.jobsOf('rappel_veille');
    expect(planned).toHaveLength(2);
    await h.at(LUNDI_18H); // heure de l'ancien rappel
    expect(await rappels()).toHaveLength(0);
    expect(planned.find((j) => j.runAt.toISOString() === '2026-12-14T17:00:00.000Z')).toBeTruthy();

    await h.at('2026-12-15T17:00:00Z'); // mardi 18h : veille du nouveau RDV
    expect(await rappels()).toHaveLength(1);
    expect(sami.body()).toContain('"parameter_name":"heure","text":"11h"'); // fenêtre fermée : modèle
  });

  it('annulé : le rappel est ignoré, rien n’est envoyé', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await sami.texte('Salut');
    await sami.choix('Annuler mon RDV');
    await sami.choix("Oui, j'annule");
    const before = h.meta.sent.length;
    await h.at(LUNDI_18H);
    expect(h.meta.sent).toHaveLength(before);
    expect(await rappels()).toHaveLength(0);
    const states = (await h.jobsOf('rappel_veille')).map((j) => j.status);
    expect(states).toEqual(['ignore']);
  });

  it('un vieux bouton « Je viens » après un déplacement ne confirme pas le nouveau créneau', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.at(LUNDI_18H);
    const oldReminder = sami.last();
    await sami.texte('Salut');
    await sami.choix('Modifier mon RDV');
    await sami.choix('Mercredi 16 déc.');
    await sami.choix('11h');
    await sami.choix('Oui');
    await sami.choix('Je viens', oldReminder);
    expect(sami.body()).toContain("n'est plus à jour");
    const [appt] = await h.appointmentsOf(SAMI);
    expect(appt!.status).toBe('confirme');
  });
});

describe('plafonds de modèles payants, par type', () => {
  it('1 seul rappel PAYANT par RDV : un RDV déplacé n’a pas de 2e modèle si la fenêtre est fermée', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.closeWindow(SAMI);
    await h.at(LUNDI_18H);
    expect((await rappels())[0]!.type).toBe('template');

    // Le client déplace son RDV (il écrit : la fenêtre s'ouvre), puis on la referme pour le test.
    await sami.texte('Salut');
    await sami.choix('Modifier mon RDV');
    await sami.choix('Mercredi 16 déc.');
    await sami.choix('11h');
    await sami.choix('Oui');
    await h.closeWindow(SAMI);
    await h.at('2026-12-15T17:00:00Z'); // veille du nouveau RDV
    const all = await rappels();
    expect(all.filter((m) => m.type === 'template' && m.status !== 'failed')).toHaveLength(1);
    expect((await h.jobsOf('rappel_veille')).map((j) => j.status).sort()).toEqual(['fait', 'ignore']);
  });

  it('… mais un message LIBRE reste possible si la fenêtre est ouverte (gratuit, pas plafonné)', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.closeWindow(SAMI);
    await h.at(LUNDI_18H);
    h.setNow('2026-12-14T19:00:00Z');
    await sami.texte('Salut');
    await sami.choix('Modifier mon RDV');
    await sami.choix('Mercredi 16 déc.');
    await sami.choix('11h');
    await sami.choix('Oui');
    await h.at('2026-12-15T17:00:00Z'); // 22 h après son dernier message : fenêtre ouverte
    const all = await rappels();
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({ type: 'buttons', category: 'service' });
  });
});

describe('message de 10h (option du salon)', () => {
  beforeEach(async () => {
    await h.db.update(salons).set({ morningConfirmationEnabled: true }).where(eq(salons.id, h.karim.salon.id));
  });
  const matin = () => h.outboundOf('confirmation_matin');

  it('désactivé par défaut : ni message ni libération', async () => {
    await h.db.update(salons).set({ morningConfirmationEnabled: false }).where(eq(salons.id, h.karim.salon.id));
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.at(LUNDI_18H);
    await h.at(MARDI_8H);
    await h.at(MARDI_10H);
    expect(await matin()).toHaveLength(0);
    expect((await h.appointmentsOf(SAMI))[0]!.status).toBe('non_confirme');
  });

  it('sans réponse au rappel : message à 8h (limite 10h) ; place libérée à 10h seulement APRÈS ce message', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.at(LUNDI_18H);
    await h.at(MARDI_8H);
    expect(await matin()).toHaveLength(1);
    expect(sami.body()).toBe("Ton RDV de 14h avec Karim n'est pas confirmé. Sans réponse avant 10h, ta place est libérée.");
    expect(sami.titles()).toEqual(['Je viens', "J'annule"]);
    expect((await h.appointmentsOf(SAMI))[0]!.status).toBe('non_confirme'); // pas libéré avant l'heure limite

    const before = h.meta.sent.length;
    await h.at(MARDI_10H);
    const [appt] = await h.appointmentsOf(SAMI);
    expect(appt).toMatchObject({ status: 'annule', cancelledBy: 'systeme' });
    expect(h.meta.sent).toHaveLength(before); // aucun message après la libération
    expect(await h.jobsOf('place_liberee')).toHaveLength(1); // puis liste d'attente
    // Faute de réponse : compte comme une annulation tardive.
    expect((await h.clientRow(SAMI)).lateCancelCount).toBe(1);
  });

  it('si le client a répondu « Je viens » au rappel : pas de message de 10h, pas de libération', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.at(LUNDI_18H);
    await sami.choix('Je viens');
    await h.at(MARDI_8H);
    await h.at(MARDI_10H);
    expect(await matin()).toHaveLength(0);
    expect((await h.appointmentsOf(SAMI))[0]!.status).toBe('confirme');
    expect((await h.clientRow(SAMI)).lateCancelCount).toBe(0);
  });

  it('« Je viens » cliqué APRÈS la libération : « ta place a été libérée » et le menu', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.at(LUNDI_18H);
    await h.at(MARDI_8H);
    const morning = sami.last();
    await h.at(MARDI_10H);
    await sami.choix('Je viens', morning);
    expect(sami.body()).toContain('Ta place a été libérée faute de réponse');
    expect(sami.body()).toContain('Choisis ta prestation');
  });

  it('RDV trop proche de l’heure limite (10h) : ni message ni libération, la place est gardée', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami, 'Coupe', 'Mardi 15 déc.', '10h');
    await h.at('2026-12-14T17:00:00Z');
    await h.at(MARDI_8H);
    await h.at(MARDI_10H);
    expect(await matin()).toHaveLength(0);
    expect((await h.appointmentsOf(SAMI))[0]!.status).toBe('non_confirme');
  });

  it('plafond : un seul message de 10h par RDV', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.at(LUNDI_18H);
    await h.at(MARDI_8H);
    await h.at('2026-12-15T07:30:00Z');
    expect(await matin()).toHaveLength(1);
  });
});

describe('honoré, lapin, annulation tardive', () => {
  const MARDI_14H = '2026-12-15T13:00:00Z';
  const MERCREDI_14H = '2026-12-16T13:00:00Z';

  it('24 h après l’heure du RDV : « honoré », compteur du client +1', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.at(MERCREDI_14H.replace('13:00', '12:59'));
    expect((await h.appointmentsOf(SAMI))[0]!.status).not.toBe('honore');
    await h.at(MERCREDI_14H);
    const [appt] = await h.appointmentsOf(SAMI);
    expect(appt!.status).toBe('honore');
    expect((await h.clientRow(SAMI)).honoredCount).toBe(1);
  });

  it('sauf si le barber a posé un « lapin » : le RDV reste lapin et le client n’est pas compté honoré', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    const [appt] = await h.appointmentsOf(SAMI);
    h.setNow('2026-12-15T15:00:00Z');
    expect(await setAttendance(h.db, { barberId: h.karim.barber.id, appointmentId: appt!.id, outcome: 'lapin', now: h.now })).toBe('ok');
    await h.at(MERCREDI_14H);
    expect((await h.appointmentsOf(SAMI))[0]!.status).toBe('lapin');
    const c = await h.clientRow(SAMI);
    expect(c).toMatchObject({ honoredCount: 0, noShowCount: 1 });
  });

  it('un lapin compte comme une annulation tardive : l’habitué n’est plus « fiable » et revoit des rappels', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await setClient(SAMI, { honoredCount: 5 });
    const [appt] = await h.appointmentsOf(SAMI);
    await setAttendance(h.db, { barberId: h.karim.barber.id, appointmentId: appt!.id, outcome: 'lapin', now: new Date('2026-12-15T15:00:00Z') });
    expect((await h.clientRow(SAMI)).lateCancelCount).toBe(1);

    // Un autre mardi : plus un habitué fiable → rappel.
    h.setNow('2026-12-15T16:00:00Z');
    await sami.texte('Salut');
    await sami.choix('Coupe');
    await sami.choix('Mardi 22 déc.');
    await sami.choix('14h');
    await sami.choix('Oui');
    await h.at('2026-12-21T17:00:00Z');
    expect(await rappels()).toHaveLength(1);
  });

  it('corriger un lapin en « venu » retire l’annulation tardive', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    const [appt] = await h.appointmentsOf(SAMI);
    const now = new Date('2026-12-15T15:00:00Z');
    await setAttendance(h.db, { barberId: h.karim.barber.id, appointmentId: appt!.id, outcome: 'lapin', now });
    await setAttendance(h.db, { barberId: h.karim.barber.id, appointmentId: appt!.id, outcome: 'honore', now });
    expect(await h.clientRow(SAMI)).toMatchObject({ honoredCount: 1, noShowCount: 0, lateCancelCount: 0 });
  });

  it('« Lapin » : possible de l’heure du RDV jusqu’à 24 h après, pas avant, pas après', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    const [appt] = await h.appointmentsOf(SAMI);
    const lapin = (iso: string) => setAttendance(h.db, { barberId: h.karim.barber.id, appointmentId: appt!.id, outcome: 'lapin', now: new Date(iso) });
    expect(await lapin('2026-12-15T12:59:00Z')).toBe('trop_tot');
    expect(await lapin('2026-12-16T13:01:00Z')).toBe('trop_tard');
    expect(await lapin('2026-12-16T13:00:00Z')).toBe('ok');
  });

  it('late_cancel_count : JAMAIS sur un imprévu ni sur une annulation par le barber', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    const [appt] = await h.appointmentsOf(SAMI);
    await declareImprevu(h.db, { barberId: h.karim.barber.id, start: new Date('2026-12-15T12:00:00Z'), end: new Date('2026-12-15T15:00:00Z') });
    expect(await markImprevuNotified(h.db, { barberId: h.karim.barber.id, appointmentId: appt!.id })).toBe(true);
    expect((await h.appointmentsOf(SAMI))[0]).toMatchObject({ status: 'annule', cancelledBy: 'barber' });
    expect(await h.clientRow(SAMI)).toMatchObject({ lateCancelCount: 0, noShowCount: 0 });
  });

  it('annulation par le client LONGTEMPS à l’avance : pas d’annulation tardive', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await sami.texte('Salut');
    await sami.choix('Annuler mon RDV');
    await sami.choix("Oui, j'annule");
    expect((await h.clientRow(SAMI)).lateCancelCount).toBe(0);
  });

  it('annulation par le client à moins de 3 h : annulation tardive (réglage LATE_CANCEL_HOURS)', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    h.setNow('2026-12-15T11:30:00Z'); // 12h30 Paris
    await sami.texte('Salut');
    await sami.choix('Annuler mon RDV');
    await sami.choix("Oui, j'annule");
    expect((await h.clientRow(SAMI)).lateCancelCount).toBe(1);
  });

  it('un RDV annulé n’est jamais marqué honoré', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await sami.texte('Salut');
    await sami.choix('Annuler mon RDV');
    await sami.choix("Oui, j'annule");
    await h.at('2026-12-17T13:00:00Z');
    expect((await h.appointmentsOf(SAMI))[0]!.status).toBe('annule');
    expect((await h.clientRow(SAMI)).honoredCount).toBe(0);
  });
});

describe('le suivi du coût sépare payant et gratuit', () => {
  it('chaque envoi garde sa raison (rappel / message de 10h / place libérée) et son type', async () => {
    const sami = h.client(SAMI);
    await h.reserver(sami);
    await h.closeWindow(SAMI);
    await h.at(LUNDI_18H);
    const rows = await h.db
      .select({ purpose: outboundMessages.purpose, type: outboundMessages.type, category: outboundMessages.category })
      .from(outboundMessages)
      .where(and(eq(outboundMessages.purpose, 'rappel')));
    expect(rows).toEqual([{ purpose: 'rappel', type: 'template', category: 'utility' }]);
    expect(await h.db.select().from(jobs).where(eq(jobs.type, 'rappel_veille'))).toHaveLength(1);
    void appointments;
  });
});
