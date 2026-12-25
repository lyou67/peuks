/**
 * Après le formulaire : le message de fin, envoyé par la file de tâches (s'il échoue, il est réessayé ;
 * s'il est rejoué, il ne part pas deux fois). C'est le 2e et dernier message d'une réservation.
 */
import { eq, sql } from 'drizzle-orm';
import { publicUrlFor } from '../agenda/public-link.js';
import type { Clock } from '../clock.js';
import type { Db } from '../db/client.js';
import { appointments, barbers, clients, conversations, flowSessions, salons, services, whatsappNumbers } from '../db/schema.js';
import { claimReviewPs, linkFlowMessages } from '../bot/booked.js';
import { EMPTY_FLOW, saveConversation } from '../bot/conversation.js';
import * as S from '../bot/screens.js';
import type { JobHandler, WorkerLog } from '../jobs/worker.js';
import { fr } from '../messages/fr.js';
import { codeMessage, createReferralCode } from '../referral/codes.js';
import type { PlageKey } from '../reminders/rules.js';
import type { Sender } from '../whatsapp/sender.js';

export const FORM_DONE_JOB = 'formulaire_fini';

export type FormDone =
  | { kind: 'rdv' | 'deplace'; appointmentId: string }
  | { kind: 'annule'; appointmentId: string; startsAt: string }
  | { kind: 'attente'; date: string; plage: PlageKey; barberName: string | null; created: boolean }
  | { kind: 'retard'; appointmentId: string; already: boolean }
  | { kind: 'collegue'; barberId: string; originBarberId: string; serviceId: string; startsAt: string };

export interface FormDoneDeps {
  db: Db;
  sender: Sender;
  clock: Clock;
  log: WorkerLog;
  publicBaseUrl?: string | undefined;
}

/** « https://wa.me/… » vers le collègue, avec le créneau choisi derrière un code. */
export async function referralUrl(
  db: Db,
  target: { number: { id: string; displayPhoneNumber: string }; barberId: string; originBarberId: string; serviceId: string; startsAt: Date },
  now: Date,
): Promise<string> {
  const { number, ...slot } = target;
  const code = await createReferralCode(db, { whatsappNumberId: number.id, ...slot }, now);
  return `https://wa.me/${number.displayPhoneNumber.replace(/\D/g, '')}?text=${encodeURIComponent(codeMessage(code))}`;
}

export function formDoneHandler(deps: FormDoneDeps): JobHandler {
  const { db, sender } = deps;

  async function screenFor(done: FormDone, to: { clientId: string; salon: typeof salons.$inferSelect }): Promise<S.Screen | null> {
    switch (done.kind) {
      case 'rdv':
      case 'deplace': {
        const [a] = await db
          .select({ a: appointments, service: services.name, barber: barbers.firstName })
          .from(appointments)
          .innerJoin(barbers, eq(barbers.id, appointments.barberId))
          .leftJoin(services, eq(services.id, appointments.serviceId))
          .where(eq(appointments.id, done.appointmentId));
        // Annulé dans la minute (écran du barber) : ce message ne serait plus vrai.
        if (!a || a.a.status === 'annule') return null;
        const isNew = done.kind === 'rdv';
        return S.confirmationScreen({
          kind: isNew ? 'cree' : 'modifie',
          barberName: a.barber,
          start: a.a.startsAt,
          serviceName: [a.service, a.a.supplementNames].filter(Boolean).join(' + '),
          priceCents: a.a.priceCents ?? 0,
          salonName: to.salon.name,
          address: to.salon.address,
          reviewUrl: isNew ? await claimReviewPs(db, { salon: to.salon, clientId: to.clientId, now: deps.clock() }) : null,
          delayUrl: await publicUrlFor(db, deps.publicBaseUrl, a.a.id),
        });
      }
      case 'annule':
        return S.cancelledScreen({ startsAt: new Date(done.startsAt) });
      case 'attente':
        return S.waitlistDoneScreen(done.created ? fr.attenteNotee(done.date, fr.plages[done.plage], done.barberName) : fr.attenteDejaNotee);
      case 'retard':
        return S.lateTextScreen(done.already ? 'dejaNote' : 'note');
      case 'collegue': {
        const [c] = await db
          .select({ name: barbers.firstName, id: whatsappNumbers.id, displayPhoneNumber: whatsappNumbers.displayPhoneNumber })
          .from(barbers)
          .innerJoin(whatsappNumbers, eq(whatsappNumbers.barberId, barbers.id))
          .where(sql`${barbers.id} = ${done.barberId} and ${whatsappNumbers.active}`)
          .limit(1);
        if (!c) return null;
        const start = new Date(done.startsAt);
        const url = await referralUrl(db, { number: c, barberId: done.barberId, originBarberId: done.originBarberId, serviceId: done.serviceId, startsAt: start }, deps.clock());
        return S.referralLinkScreen({ barberName: c.name, start, url });
      }
    }
  }

  return {
    async run(job) {
      const { sessionId, done } = job.payload as { sessionId?: string; done?: FormDone };
      if (!sessionId || !done) return 'ignore';
      const [row] = await db
        .select({ client: { id: clients.id, waId: clients.waId }, number: { id: whatsappNumbers.id, phoneNumberId: whatsappNumbers.phoneNumberId }, salon: salons, conversation: conversations })
        .from(flowSessions)
        .innerJoin(clients, eq(clients.id, flowSessions.clientId))
        .innerJoin(whatsappNumbers, eq(whatsappNumbers.id, flowSessions.whatsappNumberId))
        .leftJoin(barbers, eq(barbers.id, whatsappNumbers.barberId))
        .innerJoin(salons, eq(salons.id, sql`coalesce(${whatsappNumbers.salonId}, ${barbers.salonId})`))
        .leftJoin(conversations, eq(conversations.clientId, clients.id))
        .where(eq(flowSessions.id, sessionId));
      if (!row) return 'ignore';

      const appointmentId = 'appointmentId' in done ? done.appointmentId : null;
      if (appointmentId) {
        await db.update(flowSessions).set({ appointmentId }).where(eq(flowSessions.id, sessionId));
        if (row.conversation) {
          await linkFlowMessages(db, { clientId: row.client.id, numberId: row.number.id, since: row.conversation.flowStartedAt, appointmentId });
        }
      }
      const screen = await screenFor(done, { clientId: row.client.id, salon: row.salon });
      if (screen) {
        const result = await sender.send({
          from: row.number,
          to: row.client.waId,
          clientId: row.client.id,
          appointmentId,
          category: 'service',
          messageKey: screen.key,
          content: screen.content,
          sendKey: `${FORM_DONE_JOB}:${sessionId}`,
        });
        if (!result.ok) throw new Error(result.error);
      }
      // Le parcours est fini : on repart de zéro, compteur de messages compris. Pas après un retard,
      // qui n'interrompt pas ce que le client était en train de faire.
      if (row.conversation && done.kind !== 'retard') {
        await saveConversation(db, row.conversation.id, { ...EMPTY_FLOW, step: 'aucune', botMessages: 0 }, true);
      }
      return 'fait';
    },
  };
}
