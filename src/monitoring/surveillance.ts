/**
 * Ce qui doit réveiller Memolyou. L'adresse /surveillance ne dit que « ok » ou « erreur » ; elle est
 * interrogée par un service extérieur (UptimeRobot) qui envoie l'e-mail, y compris quand le serveur
 * Peuks ne répond plus. Le détail : dans les logs et avec `npm run alertes`.
 *
 * - tout de suite : base inaccessible, file bloquée, token refusé, problème de paiement ou de
 *   compte Meta ;
 * - refus propres à un destinataire (numéro sans WhatsApp, modèle…) : à partir de 3 différents en 1 h ;
 * - tâche abandonnée après toutes ses tentatives : pendant 1 h, puis retour à la normale, pour que
 *   la panne suivante déclenche une nouvelle alerte. Une tâche abandonnée à cause d'un refus de Meta
 *   ne compte pas ici : le refus est déjà compté par les deux règles ci-dessus.
 * - formulaire de réservation refusé ou limité par Meta, ou serveur trop lent : les clients reçoivent
 *   les boutons en attendant ;
 * - un numéro vient de passer 800 messages gratuits dans le mois : pendant 1 h.
 *
 * Aucune donnée personnelle dans les détails.
 */
import { and, desc, eq, gte, inArray, lt, or, sql } from 'drizzle-orm';
import type { Clock } from '../clock.js';
import type { Db } from '../db/client.js';
import { FREE_SERVICE_MESSAGES, justOverQuotaAlert } from '../costs/quota.js';
import { flowSessions, jobs, outboundMessages, whatsappNumbers } from '../db/schema.js';
import { refusedNumbers } from '../flows/session.js';
import { fetchPhoneNumberInfo, PhoneNumberInfoError } from '../whatsapp/phone-number-info.js';
import { META_REFUSAL } from '../whatsapp/sender.js';

export const RECENT_MS = 60 * 60_000;
export const BLOCKED_AFTER_MS = 10 * 60_000;
export const REFUSED_RECIPIENTS = 3;
const DB_TIMEOUT_MS = 8_000;

/** Codes de la doc Meta « error codes » : authentification et droits. */
const AUTH_CODES = new Set(['0', '3', '10', '190', '200', '131005', 'http_401']);
/** Compte ou numéro restreint, paiement, numéro pas enregistré. */
const ACCOUNT_CODES = new Set(['368', '131031', '131042', '131045', '131048', '133010']);

export type CodeKind = 'token' | 'compte_meta' | 'destinataire';

export function kindOfCode(code: string): CodeKind {
  const n = Number(code);
  if (AUTH_CODES.has(code) || (n >= 200 && n <= 299)) return 'token';
  return ACCOUNT_CODES.has(code) ? 'compte_meta' : 'destinataire';
}

export interface Alert {
  kind: 'base' | 'file' | 'tache' | 'token' | 'compte_meta' | 'refus' | 'formulaire' | 'quota';
  detail: string;
}

/** Retire ce qui pourrait être personnel d'un message d'erreur (paramètres SQL, numéros). */
export const scrub = (message: string) =>
  message
    .replace(/params:[\s\S]*$/i, 'params: …')
    .replace(/\+?\d(?:[\s.]?\d){7,}/g, '…')
    .replace(/\s+/g, ' ')
    .slice(0, 300);

async function databaseAlerts(db: Db, now: Date, slowForm: boolean): Promise<Alert[]> {
  const alerts: Alert[] = [];
  const since = new Date(now.getTime() - RECENT_MS);
  const stuck = new Date(now.getTime() - BLOCKED_AFTER_MS);

  const [blocked] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobs)
    .where(or(and(eq(jobs.status, 'a_faire'), lt(jobs.runAt, stuck)), and(eq(jobs.status, 'en_cours'), lt(jobs.lockedAt, stuck))));
  if (blocked!.n > 0) alerts.push({ kind: 'file', detail: `${blocked!.n} tâche(s) en retard de plus de 10 min : la file est bloquée` });

  const failed = await db
    .select({ type: jobs.type, error: jobs.lastError, at: jobs.finishedAt })
    .from(jobs)
    .where(and(eq(jobs.status, 'echec'), gte(jobs.finishedAt, since)))
    .orderBy(desc(jobs.finishedAt));
  for (const job of failed) {
    if (job.error?.includes(META_REFUSAL)) continue;
    alerts.push({ kind: 'tache', detail: `tâche ${job.type} abandonnée : ${scrub(job.error ?? 'erreur inconnue')}` });
  }

  const refused = await db
    .select({
      code: outboundMessages.errorCode,
      client: outboundMessages.clientId,
      barber: outboundMessages.barberRecipientId,
      id: outboundMessages.id,
    })
    .from(outboundMessages)
    .where(and(inArray(outboundMessages.status, ['failed']), gte(outboundMessages.statusUpdatedAt, since)));
  const recipients = new Set<string>();
  const global = new Map<string, number>();
  const others = new Map<string, number>();
  for (const r of refused) {
    const code = r.code ?? 'inconnu';
    if (kindOfCode(code) === 'destinataire') {
      recipients.add(r.client ?? r.barber ?? r.id);
      others.set(code, (others.get(code) ?? 0) + 1);
    } else global.set(code, (global.get(code) ?? 0) + 1);
  }
  for (const [code, n] of global) {
    alerts.push({ kind: kindOfCode(code) as 'token' | 'compte_meta', detail: `${n} envoi(s) refusé(s) par Meta, code ${code}` });
  }
  if (recipients.size >= REFUSED_RECIPIENTS) {
    const codes = [...others].map(([code, n]) => `${code} (×${n})`).join(', ');
    alerts.push({ kind: 'refus', detail: `envois refusés pour ${recipients.size} destinataires différents en 1 h : ${codes}` });
  }

  for (const { codes } of await refusedNumbers(db, { since })) {
    alerts.push({ kind: 'formulaire', detail: `formulaire refusé ou limité par Meta (code ${codes.join(', ')}) : les clients reçoivent les boutons` });
  }
  const [slow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(flowSessions)
    .where(and(eq(flowSessions.fallbackReason, 'lenteur'), gte(flowSessions.fallbackAt, since)));
  if (slowForm || slow!.n > 0) alerts.push({ kind: 'formulaire', detail: 'réponses trop lentes au formulaire : les clients reçoivent les boutons' });

  for (const q of await justOverQuotaAlert(db, now, RECENT_MS)) {
    alerts.push({
      kind: 'quota',
      detail: `numéro finissant par ${q.number.slice(-2)} : ${q.messages} messages gratuits utilisés ce mois-ci sur ${FREE_SERVICE_MESSAGES}`,
    });
  }
  return alerts;
}

/** `checkMeta` renvoie le code d'erreur de Meta si le token ou le compte ne répond plus, sinon null. */
export async function findAlerts(deps: { db: Db; now: Date; checkMeta?: () => Promise<string | null>; slowForm?: boolean }): Promise<Alert[]> {
  let alerts: Alert[];
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('délai dépassé')), DB_TIMEOUT_MS);
    });
    alerts = await Promise.race([databaseAlerts(deps.db, deps.now, deps.slowForm ?? false), timeout]);
  } catch (err) {
    return [{ kind: 'base', detail: `base inaccessible : ${scrub(err instanceof Error ? err.message : String(err))}` }];
  } finally {
    clearTimeout(timer);
  }
  const code = deps.checkMeta ? await deps.checkMeta() : null;
  if (code !== null) {
    alerts.push({ kind: kindOfCode(code) === 'compte_meta' ? 'compte_meta' : 'token', detail: `Meta refuse la vérification du token, code ${code}` });
  }
  return alerts;
}

/**
 * Vérifie le token sans rien envoyer (lecture des infos d'un numéro), au plus une fois toutes les
 * 5 min. Seuls les refus de token ou de compte comptent : Meta injoignable n'est pas une alerte.
 */
export function createMetaCheck(opts: {
  db: Db;
  version: string;
  accessToken: string;
  clock: Clock;
  fetchFn?: typeof fetch;
}): () => Promise<string | null> {
  let last: { at: number; code: string | null } | null = null;
  return async () => {
    const at = opts.clock().getTime();
    if (last && at - last.at < 5 * 60_000) return last.code;
    let code: string | null = null;
    try {
      const [number] = await opts.db
        .select({ phoneNumberId: whatsappNumbers.phoneNumberId })
        .from(whatsappNumbers)
        .where(eq(whatsappNumbers.active, true))
        .limit(1);
      if (number) await fetchPhoneNumberInfo({ ...opts, phoneNumberId: number.phoneNumberId });
    } catch (err) {
      if (err instanceof PhoneNumberInfoError) {
        const found = err.code ?? `http_${err.httpStatus}`;
        if (kindOfCode(found) !== 'destinataire') code = found;
      }
    }
    last = { at, code };
    return code;
  };
}
