/**
 * Retard d'un client (étape 4C, CLAUDE.md §4.6), de bout en bout : « Je suis en retard » → minutes
 * → les 3 décisions du barber, et les 5 minutes sans réponse.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadDayDelay } from '../src/agenda/delays.js';
import { parisDateTime } from '../src/agenda/time.js';
import { decisionButtonIds, mentionsLateness } from '../src/delays/client-late.js';
import { appointments, barbers, clients } from '../src/db/schema.js';
import { heure } from '../src/messages/fr.js';
import { isReliableRegular } from '../src/reminders/rules.js';
import { createHarness, type Harness } from './harness.js';

/** Mardi 15 décembre 2026. */
const DAY = '2026-12-15';
const at = (h: number, m = 0) => parisDateTime(DAY, h * 60 + m);
const PERSO = '33611223344';
const SAMI = '33700000001';
const ALI = '33700000002';

let h: Harness;
let sami: ReturnType<Harness['client']>;

beforeEach(async () => {
  h = await createHarness();
  await h.db.update(barbers).set({ personalPhone: PERSO }).where(eq(barbers.id, h.karim.barber.id));
  sami = h.client(SAMI, 'Sami');
});
afterEach(async () => {
  await h.close();
});

async function rdv(waId: string, hour: number, minute: number, name = 'Sami') {
  const [client] = await h.db
    .insert(clients)
    .values({ whatsappNumberId: h.karim.number.id, waId, firstName: name, lastMessageAt: at(13), rgpdNoticeSentAt: at(9) })
    .returning();
  const [a] = await h.db
    .insert(appointments)
    .values({ barberId: h.karim.barber.id, clientId: client!.id, startsAt: at(hour, minute), endsAt: at(hour, minute + 30), status: 'confirme' })
    .returning();
  return a!;
}

const row = async (id: string) => (await h.db.select().from(appointments).where(eq(appointments.id, id)))[0]!;
const toBarber = () => h.meta.sent.filter((s) => s.payload.to === PERSO).map((s) => s.payload);
const karim = () => h.client(PERSO, 'Karim');
const passage = async (id: string) => {
  const d = await loadDayDelay(h.db, h.karim.barber.id, DAY, h.now);
  return heure(d.shifts.find((s) => s.id === id)!.newStartsAt);
};

/** Sami, RDV de 15h, annonce 10 min de retard à 14h50. */
async function announce() {
  const a = await rdv(SAMI, 15, 0);
  h.setNow(at(14, 50));
  await sami.texte("Désolé j'ai du retard");
  await sami.choix('10 min');
  return a;
}
const decide = (a: { id: string; startsAt: Date }, i: 0 | 1 | 2) => karim().pressId(decisionButtonIds(a.id, a.startsAt)[i]);

describe('le client annonce son retard', () => {
  it.each(["j'ai 10 min de retard", 'Je suis en retard', 'RETARD désolé', 'petit retard frérot'])('détecté : « %s »', (t) => {
    expect(mentionsLateness(t)).toBe(true);
  });
  it.each(['salut', 'je veux un rdv', 'retardataire'])('pas détecté : « %s »', (t) => {
    expect(mentionsLateness(t)).toBe(false);
  });

  it('« Je suis en retard » est dans le menu s’il a un RDV aujourd’hui', async () => {
    await rdv(SAMI, 15, 0);
    h.setNow(at(14, 50));
    await sami.texte('Salut');
    expect(sami.titles()).toContain('⏱️ Je suis en retard');
    await sami.choix('⏱️ Je suis en retard');
    expect(sami.body()).toBe("Pour ton RDV de 15h, t'as combien de retard ?");
    expect(sami.titles()).toEqual(['5 min', '10 min', '15 min +']);
  });

  it('pas de ligne dans le menu sans RDV aujourd’hui', async () => {
    await rdv(SAMI, 15, 0);
    h.setNow('2026-12-14T10:00:00Z');
    await sami.texte('Salut');
    expect(sami.titles()).not.toContain('⏱️ Je suis en retard');
  });

  it('il peut encore le dire 20 min après l’heure de son RDV, plus 40 min après', async () => {
    await rdv(SAMI, 15, 0);
    h.setNow(at(15, 20));
    await sami.texte('retard');
    expect(sami.body()).toContain("t'as combien de retard");
    h.setNow(at(15, 40));
    await sami.texte('retard');
    expect(sami.body()).not.toContain("t'as combien de retard");
  });

  it('« retard » sans aucun RDV aujourd’hui : parcours normal', async () => {
    h.setNow(at(14, 50));
    await sami.texte('retard');
    expect(sami.body()).not.toContain('combien de retard');
  });

  it('il reçoit « C’est noté, ton barber te confirme » et le barber reçoit les 3 choix', async () => {
    const a = await announce();
    expect(sami.body()).toBe("C'est noté, ton barber te confirme.");
    expect(toBarber()).toHaveLength(1);
    const payload = JSON.stringify(toBarber()[0]);
    expect(payload).toContain('peuks_retard_client');
    for (const id of decisionButtonIds(a.id, a.startsAt)) expect(payload).toContain(id);
    expect(await row(a.id)).toMatchObject({ clientLateMinutes: 10, clientLateDecision: null, status: 'confirme' });
  });

  it('double clic ou deuxième message : le barber n’est prévenu qu’une fois', async () => {
    await announce();
    const choices = sami.sent().at(-2)!;
    await sami.choix('15 min +', choices);
    expect(sami.body()).toBe("C'est noté, ton barber te confirme.");
    await sami.texte('je suis en retard');
    expect(sami.body()).toBe("C'est déjà noté, t'inquiète.");
    expect(toBarber()).toHaveLength(1);
  });

  it('le bouton d’un autre client est sans effet', async () => {
    const a = await rdv(SAMI, 15, 0);
    h.setNow(at(14, 50));
    await h.client(ALI, 'Ali').pressId(`rc:${a.id}:${a.startsAt.getTime()}:10`);
    expect((await row(a.id)).clientLateReportedAt).toBeNull();
  });
});

describe('les trois décisions du barber', () => {
  it('« Je le prends » : le planning le décale, il reçoit son heure de passage', async () => {
    const a = await announce();
    h.setNow(at(14, 52));
    await decide(a, 0);
    expect(await row(a.id)).toMatchObject({ status: 'confirme', clientLateDecision: 'je_le_prends', notifiedShiftMinutes: 10 });
    expect(await passage(a.id)).toBe('15h10');
    expect(sami.body()).toBe("C'est bon, Karim t'attend. Passage prévu vers 15h10.");
  });

  it('« Je le prends » pousse le client suivant, qui est prévenu après le délai de regroupement', async () => {
    const a = await rdv(SAMI, 15, 0);
    const b = await rdv(ALI, 15, 30, 'Ali');
    h.setNow(at(14, 50));
    await sami.texte('retard');
    await sami.choix('15 min +');
    h.setNow(at(14, 52));
    await decide(a, 0);
    expect(await passage(b.id)).toBe('15h45');
    await h.at(at(14, 55));
    const toAli = h.client(ALI).sent();
    expect(toAli).toHaveLength(1);
    expect(h.client(ALI).body()).toContain('viens plutôt vers 15h45');
    // Sami connaît déjà son heure par le message de décision : pas d'alerte en plus.
    expect(sami.sent().filter((p) => JSON.stringify(p).includes('viens plutôt'))).toHaveLength(0);
  });

  it('« Après le suivant » : le suivant garde son heure, Sami passe derrière, la cascade repart', async () => {
    const a = await rdv(SAMI, 15, 0);
    const b = await rdv(ALI, 15, 30, 'Ali');
    const c = await rdv('33700000003', 16, 0, 'Momo');
    h.setNow(at(14, 50));
    await sami.texte('retard');
    await sami.choix('10 min');
    h.setNow(at(14, 52));
    await decide(a, 1);

    expect(await row(a.id)).toMatchObject({ clientLateDecision: 'apres_le_suivant', passAfterAppointmentId: b.id });
    expect(await passage(b.id)).toBe('15h30');
    expect(await passage(a.id)).toBe('16h');
    expect(await passage(c.id)).toBe('16h30');
    expect(sami.body()).toBe('Karim prend le client suivant et te prend juste après, vers 16h.');

    await h.at(at(14, 55));
    expect(h.client('33700000003').body()).toContain('viens plutôt vers 16h30');
    expect(h.client(ALI).sent()).toHaveLength(0);
  });

  it('« Après le suivant » sans client suivant : il est pris à son arrivée', async () => {
    const a = await announce();
    h.setNow(at(14, 52));
    await decide(a, 1);
    expect(await row(a.id)).toMatchObject({ clientLateDecision: 'apres_le_suivant', passAfterAppointmentId: null });
    expect(await passage(a.id)).toBe('15h10');
  });

  it('« Il reprend RDV » : annulé par le barber, aucune annulation tardive, compteur à part', async () => {
    const a = await announce();
    await h.db.update(clients).set({ honoredCount: 5 }).where(eq(clients.waId, SAMI));
    const reliableBefore = isReliableRegular(await h.clientRow(SAMI));
    h.setNow(at(14, 52));
    await decide(a, 2);

    expect(await row(a.id)).toMatchObject({ status: 'annule', cancelledBy: 'barber', clientLateDecision: 'reprend_rdv' });
    expect(await h.clientRow(SAMI)).toMatchObject({ lateRebookCount: 1, lateCancelCount: 0 });
    expect(reliableBefore).toBe(true);
    expect(isReliableRegular(await h.clientRow(SAMI))).toBe(true);
    expect(sami.body()).toBe("Désolé, Karim ne pourra pas te prendre : ton RDV de 15h est annulé. Ça ne compte pas comme une annulation de ta part. On t'en trouve un autre ?");
    expect(sami.titles()).toEqual(['Reprendre RDV']);
    await sami.choix('Reprendre RDV');
    expect(sami.titles()).toContain('Coupe');
  });

  it('une seule décision : le 2e bouton ne change rien', async () => {
    const a = await announce();
    h.setNow(at(14, 52));
    await decide(a, 0);
    await decide(a, 2);
    expect(await row(a.id)).toMatchObject({ status: 'confirme', clientLateDecision: 'je_le_prends' });
  });

  it('le bouton cliqué par quelqu’un d’autre que le barber est sans effet', async () => {
    const a = await announce();
    h.setNow(at(14, 52));
    await h.client(ALI, 'Ali').pressId(decisionButtonIds(a.id, a.startsAt)[2]);
    expect(await row(a.id)).toMatchObject({ status: 'confirme', clientLateDecision: null });
  });

  it('un collègue ne peut pas décider pour Karim', async () => {
    const a = await announce();
    await h.db.insert(barbers).values({ salonId: h.karim.salon.id, firstName: 'Yanis', status: 'salarie', personalPhone: '33655667788' });
    await h.db.update(barbers).set({ personalPhone: null }).where(eq(barbers.id, h.karim.barber.id));
    const { whatsappNumbers } = await import('../src/db/schema.js');
    await h.db.update(whatsappNumbers).set({ barberId: null, salonId: h.karim.salon.id });
    h.setNow(at(14, 52));
    await h.client('33655667788', 'Yanis').pressId(decisionButtonIds(a.id, a.startsAt)[2]);
    expect(await row(a.id)).toMatchObject({ status: 'confirme', clientLateDecision: null });
  });
});

describe('sans réponse du barber', () => {
  it('avant 5 min : rien. À 5 min : la place est gardée et le client est informé', async () => {
    const a = await announce();
    const before = sami.sent().length;
    await h.at(at(14, 54));
    expect(sami.sent()).toHaveLength(before);
    await h.at(at(14, 55));
    expect(sami.body()).toBe("Karim n'a pas pu répondre tout de suite. Ta place est gardée, viens dès que tu peux.");
    expect(await row(a.id)).toMatchObject({ status: 'confirme', clientLateDecision: null, cancelledBy: null });
    expect(await h.clientRow(SAMI)).toMatchObject({ lateCancelCount: 0, lateRebookCount: 0, noShowCount: 0 });
  });

  it('après les 5 min, les boutons du barber ne font plus rien', async () => {
    const a = await announce();
    await h.at(at(14, 56));
    await decide(a, 2);
    expect(await row(a.id)).toMatchObject({ status: 'confirme', clientLateDecision: null });
  });

  it('décision prise avant les 5 min : pas de message « place gardée »', async () => {
    const a = await announce();
    h.setNow(at(14, 52));
    await decide(a, 0);
    await h.at(at(14, 57));
    expect(sami.sent().filter((p) => JSON.stringify(p).includes('place est gardée'))).toHaveLength(0);
  });

  it('RDV annulé entre-temps : pas de message « place gardée »', async () => {
    const a = await announce();
    await h.db.update(appointments).set({ status: 'annule' }).where(eq(appointments.id, a.id));
    const before = sami.sent().length;
    await h.at(at(14, 56));
    expect(sami.sent()).toHaveLength(before);
  });

  it('barber sans numéro perso : aucun WhatsApp au barber, la place est gardée pareil', async () => {
    await h.db.update(barbers).set({ personalPhone: null }).where(eq(barbers.id, h.karim.barber.id));
    await announce();
    expect(toBarber()).toHaveLength(0);
    await h.at(at(14, 55));
    expect(sami.body()).toContain('Ta place est gardée');
  });
});
