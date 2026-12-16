/**
 * Alertes de retard de bout en bout (étape 4C) : clic → délai de regroupement → message au client.
 * Vraie app, vrai Postgres en mémoire, faux Meta, horloge avancée à la main.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadDayDelay, pressDelay, type DelayKind } from '../src/agenda/delays.js';
import { parisDateTime } from '../src/agenda/time.js';
import { alertsPending } from '../src/delays/alerts.js';
import { appointments, barbers, clients, whatsappNumbers } from '../src/db/schema.js';
import { createHarness, type Harness } from './harness.js';

/** Mardi 15 décembre 2026 : Karim travaille. */
const DAY = '2026-12-15';
const at = (h: number, m = 0) => parisDateTime(DAY, h * 60 + m);
const BASE = 'https://peuks.test';

let h: Harness;

beforeEach(async () => {
  h = await createHarness({ publicBaseUrl: BASE });
});
afterEach(async () => {
  await h.close();
});

/** Un RDV de 30 min chez Karim (ou un autre barber). `window` : le client a écrit il y a une heure. */
async function rdv(
  waId: string,
  hour: number,
  minute: number,
  opts: { window?: boolean; barberId?: string; numberId?: string; name?: string } = {},
) {
  const [client] = await h.db
    .insert(clients)
    .values({
      whatsappNumberId: opts.numberId ?? h.karim.number.id,
      waId,
      firstName: opts.name ?? 'Sami',
      lastMessageAt: opts.window === false ? at(-72) : at(13),
    })
    .returning();
  const [a] = await h.db
    .insert(appointments)
    .values({
      barberId: opts.barberId ?? h.karim.barber.id,
      clientId: client!.id,
      startsAt: at(hour, minute),
      endsAt: at(hour, minute + 30),
      status: 'confirme',
    })
    .returning();
  return a!;
}

const press = async (kind: DelayKind, when: Date) => {
  h.setNow(when);
  return pressDelay(h.db, { barberId: h.karim.barber.id, kind, now: when });
};
const sentTo = (waId: string) => h.meta.sent.filter((s) => s.payload.to === waId).map((s) => s.payload);
const text = (p: Record<string, unknown>) => (p.type === 'template' ? JSON.stringify(p.template) : (p.text as { body: string }).body);
const notified = async (id: string) => (await h.db.select().from(appointments).where(eq(appointments.id, id)))[0]!.notifiedShiftMinutes;

describe('regroupement des appuis', () => {
  it('rien ne part avant le délai de 2 min', async () => {
    await rdv('33600000001', 14, 30);
    await press('plus_20', at(14, 5));
    await h.at(at(14, 6));
    expect(h.meta.sent).toHaveLength(0);
    await h.at(at(14, 8));
    expect(h.meta.sent).toHaveLength(1);
  });

  it('+10 puis +10 : un seul message, avec l’heure finale', async () => {
    await rdv('33600000001', 14, 0, { name: 'Ali' });
    const b = await rdv('33600000002', 14, 30);
    await press('plus_10', at(14, 5));
    await press('plus_10', at(14, 6));
    // La tâche du 1er clic arrive à échéance : un clic plus récent existe, elle s'efface.
    await h.at(at(14, 7, ));
    expect(h.meta.sent).toHaveLength(0);
    await h.at(at(14, 9));
    expect(sentTo('33600000002')).toHaveLength(1);
    expect(text(sentTo('33600000002')[0]!)).toContain('viens plutôt vers 14h50');
    expect(await notified(b.id)).toBe(20);
  });

  it('+20 puis « À l’heure » avant la fin du délai : aucun message', async () => {
    await rdv('33600000001', 14, 30);
    await press('plus_20', at(14, 5));
    await press('a_l_heure', at(14, 6));
    await h.at(at(14, 20));
    expect(h.meta.sent).toHaveLength(0);
  });
});

describe('qui est prévenu', () => {
  it('10 min : personne. Le client déjà installé : jamais', async () => {
    await rdv('33600000001', 14, 0, { name: 'Ali' });
    await rdv('33600000002', 14, 30);
    await press('plus_10', at(14, 5));
    await h.at(at(14, 10));
    expect(h.meta.sent).toHaveLength(0);
    await press('plus_10', at(14, 11));
    await h.at(at(14, 14));
    expect(sentTo('33600000001')).toHaveLength(0);
    expect(sentTo('33600000002')).toHaveLength(1);
  });

  it('un trou absorbe le retard : le client après le trou ne reçoit rien', async () => {
    await rdv('33600000001', 14, 0);
    await rdv('33600000002', 14, 30);
    await rdv('33600000003', 16, 0);
    await press('plus_20', at(14, 5));
    await h.at(at(14, 8));
    expect(sentTo('33600000002')).toHaveLength(1);
    expect(sentTo('33600000003')).toHaveLength(0);
  });

  it('déjà prévenu : pas de nouveau message pour 10 min de plus, un message pour 20', async () => {
    const b = await rdv('33600000002', 15, 0);
    await rdv('33600000001', 14, 30);
    await press('plus_20', at(14, 35));
    await h.at(at(14, 38));
    expect(sentTo('33600000002')).toHaveLength(1);
    expect(await notified(b.id)).toBe(20);

    await press('plus_10', at(14, 40));
    await h.at(at(14, 43));
    expect(sentTo('33600000002')).toHaveLength(1);

    await press('plus_10', at(14, 45));
    await h.at(at(14, 48));
    expect(sentTo('33600000002')).toHaveLength(2);
    expect(text(sentTo('33600000002')[1]!)).toContain('viens plutôt vers 15h40');
  });

  it('le retard de Karim ne touche jamais les clients de Yanis', async () => {
    const [yanis] = await h.db.insert(barbers).values({ salonId: h.karim.salon.id, firstName: 'Yanis', status: 'salarie' }).returning();
    const [n] = await h.db.insert(whatsappNumbers).values({ phoneNumberId: 'yanis', displayPhoneNumber: '+1', barberId: yanis!.id, kind: 'test' }).returning();
    await rdv('33600000002', 14, 30);
    const other = await rdv('33600000009', 14, 30, { barberId: yanis!.id, numberId: n!.id });
    await press('plus_20', at(14, 5));
    await press('plus_20', at(14, 6));
    await h.at(at(14, 10));
    expect(sentTo('33600000002')).toHaveLength(1);
    expect(sentTo('33600000009')).toHaveLength(0);
    expect(await notified(other.id)).toBe(0);
    expect((await loadDayDelay(h.db, yanis!.id, DAY, at(14, 10))).currentMinutes).toBe(0);
  });

  it('un RDV annulé entre le clic et l’envoi ne reçoit rien', async () => {
    const b = await rdv('33600000002', 14, 30);
    await press('plus_20', at(14, 5));
    await h.db.update(appointments).set({ status: 'annule' }).where(eq(appointments.id, b.id));
    await h.at(at(14, 8));
    expect(h.meta.sent).toHaveLength(0);
  });
});

describe('message libre ou modèle', () => {
  it('fenêtre ouverte : message libre, avec le lien de suivi', async () => {
    await rdv('33600000002', 14, 30);
    await press('plus_20', at(14, 5));
    await h.at(at(14, 8));
    const [msg] = sentTo('33600000002');
    expect(msg!.type).toBe('text');
    expect(text(msg!)).toContain('Pour ton RDV de 14h30, viens plutôt vers 14h50');
    expect(text(msg!)).toMatch(/Suivre en direct → https:\/\/peuks\.test\/r\/[0-9a-f-]{36}/);
  });

  it('fenêtre fermée : modèle utility approuvé', async () => {
    await rdv('33600000002', 14, 30, { window: false });
    await press('plus_20', at(14, 5));
    await h.at(at(14, 8));
    const [msg] = sentTo('33600000002');
    expect(msg!.type).toBe('template');
    expect(text(msg!)).toContain('peuks_alerte_retard');
    expect(await h.outboundOf('alerte_retard')).toHaveLength(1);
  });

  it('au plus 2 modèles payants par RDV ; ensuite le client reste à prévenir par le barber', async () => {
    const b = await rdv('33600000002', 17, 0, { window: false });
    await rdv('33600000001', 14, 30);
    for (const [kind, when] of [['plus_20', at(14, 35)], ['plus_20', at(14, 40)], ['plus_20', at(14, 45)]] as const) {
      await press(kind, when);
      // Sans trou pour absorber : on colle le RDV de 14h30 à celui de 17h.
      await h.db.update(appointments).set({ endsAt: at(17) }).where(eq(appointments.startsAt, at(14, 30)));
      await h.at(new Date(when.getTime() + 3 * 60_000));
    }
    expect(sentTo('33600000002').filter((p) => p.type === 'template')).toHaveLength(2);
    const delay = await loadDayDelay(h.db, h.karim.barber.id, DAY, at(14, 50));
    expect(delay.shifts.find((s) => s.id === b.id)!.needsNotice).toBe(true);
    expect(await alertsPending(h.db, { barberId: h.karim.barber.id, day: DAY, revision: delay.revision })).toBe(false);
  });

  it('refus de Meta : pas noté « prévenu », la tâche réessaie, l’écran rend la main au barber', async () => {
    const b = await rdv('33600000002', 14, 30);
    await press('plus_20', at(14, 5));
    const rev = { barberId: h.karim.barber.id, day: DAY, revision: 1 };
    expect(await alertsPending(h.db, rev)).toBe(true);
    h.meta.failNextSend();
    await h.at(at(14, 8));
    expect(await notified(b.id)).toBe(0);
    expect(await alertsPending(h.db, rev)).toBe(false);
    await h.at(at(14, 10));
    expect(await notified(b.id)).toBe(20);
    expect(sentTo('33600000002')).toHaveLength(1);
  });
});

describe('jamais rappelé pour venir plus tôt', () => {
  async function toldForty(window: boolean) {
    await rdv('33600000001', 14, 0, { name: 'Ali' });
    const b = await rdv('33600000002', 14, 30);
    await press('plus_20', at(14, 5));
    await press('plus_20', at(14, 6));
    await h.at(at(14, 9));
    expect(await notified(b.id)).toBe(40);
    if (!window) await h.db.update(clients).set({ lastMessageAt: at(-72) }).where(eq(clients.waId, '33600000002'));
    return b;
  }

  it('retard annulé : « tu peux venir si t’es dispo », une seule fois, et l’heure donnée ne change pas', async () => {
    const b = await toldForty(true);
    await press('a_l_heure', at(14, 10));
    await h.at(at(14, 13));
    const msgs = sentTo('33600000002');
    expect(msgs).toHaveLength(2);
    expect(text(msgs[1]!)).toBe("Ça avance mieux que prévu : tu peux venir à 14h30 si t'es dispo. Sinon pas de souci, garde l'heure qu'on t'a donnée.");
    expect(await notified(b.id)).toBe(40);

    await press('a_l_heure', at(14, 15));
    await h.at(at(14, 18));
    expect(sentTo('33600000002')).toHaveLength(2);
  });

  it('fenêtre fermée : aucun message, jamais de modèle payant pour ça', async () => {
    await toldForty(false);
    const before = sentTo('33600000002').length;
    await press('a_l_heure', at(14, 10));
    await h.at(at(14, 13));
    expect(sentTo('33600000002')).toHaveLength(before);
  });
});

describe('page publique du RDV', () => {
  const page = (token: string) => h.app.inject({ method: 'GET', url: `/r/${token}` });
  const state = async (token: string) => (await h.app.inject({ method: 'GET', url: `/r/${token}/etat` })).json();

  it('à l’heure, puis en retard, puis « tu peux venir plus tôt »', async () => {
    await rdv('33600000001', 14, 0, { name: 'Ali' });
    const b = await rdv('33600000002', 14, 30);
    h.setNow(at(14, 2));
    expect(await state(b.publicToken)).toEqual({ titre: "Karim est à l'heure", detail: 'Passage prévu à 14h30', note: '' });

    await press('plus_20', at(14, 5));
    expect(await state(b.publicToken)).toEqual({ titre: 'Karim a ~20 min de retard', detail: 'Passage prévu vers 14h50', note: '' });

    await h.at(at(14, 8));
    await press('a_l_heure', at(14, 10));
    expect(await state(b.publicToken)).toEqual({
      titre: 'Karim a ~20 min de retard',
      detail: 'Passage prévu vers 14h50',
      note: "Ça avance mieux que prévu : tu peux venir à 14h30 si t'es dispo. Sinon pas de souci, garde l'heure qu'on t'a donnée.",
    });
  });

  it('aucune donnée personnelle : ni prénom du client, ni numéro', async () => {
    const b = await rdv('33612345678', 14, 30, { name: 'Mouloud' });
    h.setNow(at(14, 2));
    const res = await page(b.publicToken);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Karim');
    expect(res.body).not.toContain('Mouloud');
    expect(res.body).not.toContain('33612345678');
    expect(res.headers['x-robots-tag']).toBe('noindex');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  });

  it('avant le jour J, RDV annulé, RDV passé', async () => {
    const b = await rdv('33600000002', 14, 30);
    h.setNow('2026-12-14T08:00:00Z');
    expect((await state(b.publicToken)).titre).toBe('Ton RDV avec Karim est mardi 15 déc. à 14h30');
    h.setNow(at(18));
    expect((await state(b.publicToken)).titre).toBe('Ce RDV est passé.');
    await h.db.update(appointments).set({ status: 'annule' }).where(eq(appointments.id, b.id));
    expect((await state(b.publicToken)).titre).toBe("Ce RDV n'est plus prévu.");
  });

  it('code inconnu ou mal formé : 404', async () => {
    expect((await page('00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    expect((await page('nimporte')).statusCode).toBe(404);
  });

  it('« C’est calé » contient le lien de suivi, sans message en plus', async () => {
    const c = h.client('33700000001');
    await h.reserver(c);
    expect(c.body()).toContain("C'est calé avec Karim");
    const [a] = await h.appointmentsOf('33700000001');
    expect(c.body()).toContain(`⏱️ Voir si Karim a du retard → ${BASE}/r/${a!.publicToken}`);
    expect(c.sent()).toHaveLength(5);
  });
});
