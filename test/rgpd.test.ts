/**
 * RDV saisi à la main et données personnelles : phrase d'information au premier message, et
 * effacement sur demande (prénom et numéro saisis compris).
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addManualAppointment } from '../src/agenda/manual.js';
import { listServices } from '../src/agenda/settings.js';
import { parisDateTime } from '../src/agenda/time.js';
import { appointments, clients, conversations } from '../src/db/schema.js';
import { eraseClient } from '../src/privacy/erase.js';
import { createHarness, type Harness } from './harness.js';

const SAMI = '33600000001';
let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await h.close();
});

async function add(day: string, hour: number, phone: string | null) {
  const [coupe] = await listServices(h.db, h.karim.barber.id);
  const r = await addManualAppointment(h.db, {
    barberId: h.karim.barber.id,
    serviceId: coupe!.id,
    startsAt: parisDateTime(day, hour * 60),
    firstName: 'Momo',
    phone,
    now: h.now,
  });
  if (!r.ok) throw new Error(r.reason);
  return r.appointmentId;
}

describe('phrase d’information', () => {
  it('son premier message est « je suis en retard » : il la reçoit quand même', async () => {
    h.setNow('2026-12-15T08:00:00Z'); // mardi 9h
    await add('2026-12-15', 14, SAMI);
    const sami = h.client(SAMI, 'Sami');
    await sami.texte('j’ai 10 min de retard');
    expect(sami.titles()).toEqual(['5 min', '10 min', '15 min +']);
    expect(sami.body()).toContain('On garde ton numéro et ton prénom');
  });
});

describe('effacement sur demande', () => {
  it('à blanc : rien ne change ; appliqué : fiche, prénom et numéro saisis effacés, RDV à venir annulés', async () => {
    const sami = h.client(SAMI, 'Sami');
    await sami.texte('Salut');
    await add('2026-12-15', 14, SAMI); // relié à sa fiche
    await h.db.insert(appointments).values({
      barberId: h.karim.barber.id,
      startsAt: parisDateTime('2026-12-15', 16 * 60),
      endsAt: parisDateTime('2026-12-15', 17 * 60),
      status: 'confirme',
      source: 'barber',
      manualFirstName: 'Momo',
      manualPhone: SAMI, // numéro saisi, pas relié
    });
    const other = await add('2026-12-15', 10, '33699999999');

    const dry = await eraseClient(h.db, { waId: SAMI, now: h.now, apply: false });
    expect(dry).toMatchObject({ clients: 1, appointments: 2 });
    expect(dry.cancelled).toHaveLength(2);
    expect(await h.db.select().from(clients)).toHaveLength(1);

    await eraseClient(h.db, { waId: SAMI, now: h.now, apply: true });
    expect(await h.db.select().from(clients)).toHaveLength(0);
    expect(await h.db.select().from(conversations)).toHaveLength(0);
    const rows = await h.db.select().from(appointments);
    expect(rows).toHaveLength(3);
    for (const r of rows.filter((x) => x.id !== other)) {
      expect(r).toMatchObject({ clientId: null, manualFirstName: null, manualPhone: null, status: 'annule', cancelledBy: 'client' });
    }
    const [kept] = await h.db.select().from(appointments).where(eq(appointments.id, other));
    expect(kept).toMatchObject({ manualFirstName: 'Momo', manualPhone: '33699999999' });
  });
});
