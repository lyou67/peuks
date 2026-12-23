/**
 * Le barber a déplacé ou annulé un RDV saisi à la main, dont le client est relié à WhatsApp.
 *
 * - Annulé : modèle `peuks_imprevu` (fenêtre fermée) ou son texte en message libre (fenêtre
 *   ouverte), bouton « Reprendre RDV ».
 * - Déplacé : message libre si la fenêtre de 24 h est ouverte, avec « Modifier » / « Annuler ».
 *   Fenêtre fermée : aucun modèle ne convient encore, le barber prévient lui-même.
 * - Jamais plafonné (comme un imprévu). Message pas parti : le client reste « À prévenir toi-même ».
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Clock } from '../clock.js';
import type { Db } from '../db/client.js';
import { appointments, barbers, clients, jobs, outboundMessages, whatsappNumbers } from '../db/schema.js';
import { enqueue } from '../jobs/queue.js';
import type { JobHandler, WorkerLog } from '../jobs/worker.js';
import { fr, heure, jourCourt, MENU_BUTTONS } from '../messages/fr.js';
import type { Sender } from '../whatsapp/sender.js';
import { TEMPLATES } from '../whatsapp/templates.js';
import { UPCOMING_STATUSES } from './appointments.js';
import { parisDate } from './time.js';

export const BARBER_CHANGE_JOB = 'rdv_barber';

const [RESERVER, MODIFIER, ANNULER] = MENU_BUTTONS;

const jobKey = (appointmentId: string, changeAt: Date) => `rdv_barber:${appointmentId}:${changeAt.getTime()}`;

export async function enqueueBarberChange(db: Db, opts: { appointmentId: string; changeAt: Date; groupingSeconds: number }): Promise<void> {
  // Pas liée au RDV (`appointment`) : annulé, la tâche serait ignorée.
  await enqueue(db, {
    type: BARBER_CHANGE_JOB,
    runAt: new Date(opts.changeAt.getTime() + opts.groupingSeconds * 1000),
    payload: { appointmentId: opts.appointmentId, changeAtMs: opts.changeAt.getTime() },
    dedupeKey: jobKey(opts.appointmentId, opts.changeAt),
  });
}

/** Parmi ces changements, ceux dont le message va partir (aucune tentative ratée). */
export async function barberChangeSending(db: Db, changes: { id: string; changeAt: Date }[]): Promise<Set<string>> {
  if (changes.length === 0) return new Set();
  const keys = new Map(changes.map((c) => [jobKey(c.id, c.changeAt), c.id]));
  const rows = await db
    .select({ key: jobs.dedupeKey, status: jobs.status, attempts: jobs.attempts })
    .from(jobs)
    .where(inArray(jobs.dedupeKey, [...keys.keys()]));
  const out = new Set<string>();
  for (const r of rows) {
    const sending = (r.status === 'a_faire' && r.attempts === 0) || (r.status === 'en_cours' && r.attempts <= 1);
    if (sending && r.key) out.add(keys.get(r.key)!);
  }
  return out;
}

async function reachedMeta(db: Db, outboundId: string | null): Promise<boolean> {
  if (!outboundId) return false;
  const [row] = await db.select({ status: outboundMessages.status }).from(outboundMessages).where(eq(outboundMessages.id, outboundId));
  return row !== undefined && row.status !== 'failed' && row.status !== 'en_cours';
}

export function barberChangeHandler(deps: { db: Db; sender: Sender; clock: Clock; log: WorkerLog }): JobHandler {
  const { db, sender, log } = deps;
  return {
    async run(job) {
      const p = job.payload as { appointmentId?: string; changeAtMs?: number };
      if (!p.appointmentId || !p.changeAtMs) return 'ignore';
      const now = deps.clock();
      const [a] = await db
        .select({
          id: appointments.id,
          status: appointments.status,
          startsAt: appointments.startsAt,
          from: appointments.barberChangeFrom,
          changeAt: appointments.barberChangeAt,
          barberName: barbers.firstName,
          clientId: clients.id,
          waId: clients.waId,
          numberId: whatsappNumbers.id,
          phoneNumberId: whatsappNumbers.phoneNumberId,
        })
        .from(appointments)
        .innerJoin(barbers, eq(barbers.id, appointments.barberId))
        .innerJoin(clients, eq(clients.id, appointments.clientId))
        .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, clients.whatsappNumberId))
        .where(and(eq(appointments.id, p.appointmentId), eq(clients.excluded, false), isNull(appointments.barberChangeNotifiedAt)));
      // Un changement plus récent a sa propre tâche.
      if (!a || !a.from || a.changeAt?.getTime() !== p.changeAtMs) return 'ignore';

      const cancelled = a.status === 'annule';
      if (!cancelled && !(UPCOMING_STATUSES as readonly string[]).includes(a.status)) return 'ignore';
      if ((cancelled ? a.from : a.startsAt) <= now) return 'ignore';

      const base = {
        from: { id: a.numberId, phoneNumberId: a.phoneNumberId },
        to: { kind: 'client' as const, clientId: a.clientId, waId: a.waId },
        purpose: 'imprevu' as const,
        sendKey: jobKey(a.id, a.changeAt),
        appointmentId: a.id,
      };
      const result = await sender.smartSend(
        cancelled
          ? {
              ...base,
              template: {
                def: TEMPLATES.imprevu,
                params: { barber: a.barberName, jour: jourCourt(parisDate(a.from)), heure: heure(a.from) },
                buttonIds: [RESERVER.id],
              },
            }
          : {
              ...base,
              free: {
                key: 'rdv_deplace',
                content: {
                  type: 'buttons',
                  body: fr.rdvDeplace(a.barberName, a.from, a.startsAt),
                  buttons: [MODIFIER, ANNULER],
                },
              },
            },
      );
      if (result.outcome === 'echec') throw new Error(`Message de RDV ${cancelled ? 'annulé' : 'déplacé'} refusé par Meta : ${result.error}`);
      if (result.outcome === 'envoye' || (result.outcome === 'deja_envoye' && (await reachedMeta(db, result.outboundId)))) {
        await db
          .update(appointments)
          .set({ barberChangeNotifiedAt: deps.clock() })
          .where(and(eq(appointments.id, a.id), eq(appointments.barberChangeAt, a.changeAt)));
      } else {
        log.info({ appointmentId: a.id, outcome: result.outcome }, 'Changement de RDV non annoncé : au barber de prévenir');
      }
      return 'fait';
    },
  };
}
