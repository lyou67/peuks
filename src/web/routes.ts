/**
 * Routes de l'écran barber.
 *
 *   GET  /b/:code                      ouvre la session (lien secret) puis renvoie vers /ecran
 *   GET  /ecran                        gérant : le salon ; barber : son planning
 *   GET  /ecran/barber/:id[?jour=…]    planning du jour
 *   POST /ecran/barber/:id/…           retard, prévenu, bloquer, débloquer, imprévu, venu / lapin
 *   GET  /ecran/barber/:id/reglages    horaires, créneaux, prestations, fiche du loueur
 *   POST /ecran/salon/fiche | /bilan | /liens   gérant : fiche du salon, bilan du dimanche, liens d'accès
 *
 * Chaque action revérifie les droits (permissions.ts) côté serveur : masquer un bouton ne suffit pas.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { blockRange, imprevuAffected, LAPIN_WINDOW_MS, loadPlanning, markImprevuNotified, occupancy, removeBlock, setAttendance } from '../agenda/day.js';
import { listWaitlistForBarber } from '../waitlist/entries.js';
import { enqueueFreedRange } from '../waitlist/offers.js';
import { DELAY_KINDS, loadDayDelay, markDelayNotified, pressDelay, type DelayKind } from '../agenda/delays.js';
import { alertsPending } from '../delays/alerts.js';
import { decideClientLate, listPendingLates, type LateDecision } from '../delays/client-late.js';
import { applyImprevu, imprevuSending, listAffected, markCancelledNotified } from '../imprevu/imprevu.js';
import type { Policy } from '../reminders/rules.js';
import {
  checkBookingSettings,
  checkDelayCheckSettings,
  updateDelayCheckSettings,
  checkRenterProfile,
  checkSalonProfile,
  checkService,
  checkSummarySettings,
  updateSummarySettings,
  listServices,
  loadWeekHours,
  parseRanges,
  saveService,
  setWeekHours,
  updateBookingSettings,
  updateRenterProfile,
  updateRenterReferral,
  updateSalonReferral,
  updateSalonProfile,
  type Range,
} from '../agenda/settings.js';
import { addDays, isoWeekday, parisDate, parisDateTime, timeToMinutes } from '../agenda/time.js';
import type { Db } from '../db/client.js';
import { accessLinks, barbers, salons } from '../db/schema.js';
import {
  createAccessLink,
  findActiveLinkById,
  findActiveLinkByToken,
  linkUrl,
  makeSessionValue,
  readCookie,
  readSessionValue,
  revokeLinks,
  SESSION_COOKIE,
  touchLink,
  type Principal,
} from './access.js';
import {
  canEditRenterProfile,
  canEditRenterReferral,
  canEditSalon,
  canDeclareImprevu,
  canEditSchedule,
  canManageLinks,
  canOperateDay,
  canViewAgenda,
  canViewOccupancy,
  type TargetBarber,
} from './permissions.js';
import { errorPage, imprevuConfirmPage, newLinkPage, OK_MESSAGES, planningPage, salonPage, settingsPage, timeInput, type Flash } from './views.js';

export interface WebDeps {
  db: Db;
  /** SESSION_SECRET. Absent : l'écran est désactivé (le bot, lui, marche). */
  sessionSecret: string | undefined;
  /** Adresse publique du serveur, pour fabriquer les liens (sinon déduite de la requête). */
  publicBaseUrl: string | undefined;
  secureCookies: boolean;
  now: () => Date;
  policy: Policy;
}

type Form = Record<string, string | undefined>;
const UUID = /^[0-9a-f-]{36}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const validDay = (v: unknown): v is string =>
  typeof v === 'string' && DAY.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().startsWith(v);

export async function webRoutes(app: FastifyInstance, deps: WebDeps): Promise<void> {
  const { db } = deps;

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 64 * 1024 }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(String(body))));
  });

  const send = (reply: FastifyReply, htmlText: string, code = 200) =>
    reply.code(code).header('cache-control', 'no-store').header('x-frame-options', 'DENY').type('text/html; charset=utf-8').send(htmlText);

  const sendError = (reply: FastifyReply, code: number, title: string, text: string) => send(reply, errorPage(title, text), code);

  // Formulaires envoyés depuis un autre site : refusés (en plus du cookie SameSite=Lax).
  app.addHook('preHandler', async (req, reply) => {
    if (req.method !== 'POST') return;
    const origin = req.headers.origin;
    if (origin && origin !== 'null') {
      let host: string | null = null;
      try {
        host = new URL(origin).host;
      } catch {
        host = null;
      }
      if (host !== req.headers.host) return sendError(reply, 403, 'Refusé', 'Action refusée.');
    }
  });

  const cookie = (value: string, maxAge: number) =>
    `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${deps.secureCookies ? '; Secure' : ''}`;

  /** Qui est connecté (ou null après avoir envoyé la page d'erreur). */
  async function auth(req: FastifyRequest, reply: FastifyReply): Promise<Principal | null> {
    if (!deps.sessionSecret) {
      await sendError(reply, 503, 'Écran indisponible', 'L’écran barber n’est pas encore configuré (SESSION_SECRET).');
      return null;
    }
    const linkId = readSessionValue(deps.sessionSecret, readCookie(req.headers.cookie, SESSION_COOKIE), deps.now());
    const principal = linkId ? await findActiveLinkById(db, linkId) : null;
    if (!principal) {
      await sendError(reply, 401, 'Connexion', 'Ouvre ton lien personnel Fade pour accéder à ton écran. Si ton lien ne marche plus, demande-en un nouveau.');
      return null;
    }
    await touchLink(db, principal.linkId);
    return principal;
  }

  async function loadBarber(id: string) {
    if (!isUuid(id)) return null;
    const [b] = await db.select().from(barbers).where(eq(barbers.id, id));
    return b ?? null;
  }

  /** Barber visé par l'URL, si la personne connectée a le droit `allowed`. */
  async function target(
    req: FastifyRequest,
    reply: FastifyReply,
    allowed: (p: Principal, b: TargetBarber) => boolean,
  ): Promise<{ p: Principal; b: NonNullable<Awaited<ReturnType<typeof loadBarber>>> } | null> {
    const p = await auth(req, reply);
    if (!p) return null;
    const b = await loadBarber((req.params as { id: string }).id);
    if (!b || !allowed(p, b)) {
      await sendError(reply, 403, 'Accès refusé', 'Tu n’as pas accès à cette page.');
      return null;
    }
    return { p, b };
  }

  const okFlash = (req: FastifyRequest): Flash | null => {
    const code = (req.query as Form).ok;
    return code && OK_MESSAGES[code] ? { kind: 'ok', text: OK_MESSAGES[code] } : null;
  };

  const backToDay = (reply: FastifyReply, barberId: string, day: string | undefined, ok: string) =>
    reply.redirect(`/ecran/barber/${barberId}?${new URLSearchParams({ ...(validDay(day) ? { jour: day } : {}), ok })}`, 303);

  // -------------------------------------------------------------------------
  // Connexion
  // -------------------------------------------------------------------------

  app.get('/b/:code', async (req, reply) => {
    if (!deps.sessionSecret) return sendError(reply, 503, 'Écran indisponible', 'L’écran barber n’est pas encore configuré.');
    const principal = await findActiveLinkByToken(db, (req.params as { code: string }).code);
    if (!principal) return sendError(reply, 404, 'Lien invalide', 'Ce lien ne marche pas, ou il a été remplacé par un nouveau. Demande un nouveau lien.');
    const session = makeSessionValue(deps.sessionSecret, principal.linkId, deps.now());
    await touchLink(db, principal.linkId);
    return reply.header('set-cookie', cookie(session.value, session.maxAgeSeconds)).header('referrer-policy', 'no-referrer').redirect('/ecran', 303);
  });

  app.post('/ecran/deconnexion', async (_req, reply) =>
    reply.header('set-cookie', cookie('', 0)).redirect('/ecran', 303),
  );

  app.get('/ecran', async (req, reply) => {
    const p = await auth(req, reply);
    if (!p) return reply;
    if (p.role === 'barber') return reply.redirect(`/ecran/barber/${p.barberId}`, 303);
    return send(reply, await salonHtml(p, okFlash(req)));
  });

  // -------------------------------------------------------------------------
  // Planning du jour
  // -------------------------------------------------------------------------

  async function planningHtml(p: Principal, b: TargetBarber & { firstName: string }, dayRaw: string | undefined, flash: Flash | null) {
    const now = deps.now();
    const today = parisDate(now);
    const day = validDay(dayRaw) ? dayRaw : today;
    const isToday = day === today;
    // Semaine affichée (lundi → dimanche) : lecture seule, pour l'onglet « Semaine ».
    const monday = addDays(day, 1 - isoWeekday(day));
    const weekDays = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
    const [{ appts, blocks, hours }, delay, waitlist] = await Promise.all([
      loadPlanning(db, b.id, day),
      loadDayDelay(db, b.id, day, now),
      listWaitlistForBarber(db, { barberId: b.id, from: parisDateTime(day, 0), to: parisDateTime(addDays(day, 1), 0), now }),
    ]);
    // Un jour après l'autre : une vingtaine de requêtes d'un coup bloque le pooler Supabase.
    const week: ({ day: string } & Awaited<ReturnType<typeof loadPlanning>>)[] = [];
    for (const d of weekDays) week.push({ day: d, ...(await loadPlanning(db, b.id, d)) });
    const shiftOf = new Map(delay.shifts.map((s) => [s.id, s]));
    // La cascade a bougé aujourd'hui : clic de retard, ou décision sur le retard d'un client.
    const showShifts = isToday && delay.revision + delay.declaredMinutes > 0;
    const autoAlerts = showShifts && (await alertsPending(db, { barberId: b.id, day, revision: delay.revision }));
    const lastEnd = hours.length ? hours[hours.length - 1]!.endTime.slice(0, 5) : '19:00';
    const nowClock = timeInput(new Date(Math.floor(now.getTime() / 300_000) * 300_000));
    return planningPage({
      barber: { id: b.id, firstName: b.firstName },
      day,
      isToday,
      prevDay: addDays(day, -1),
      nextDay: addDays(day, 1),
      viewerIsManager: p.role === 'gerant',
      hours,
      delay: isToday ? { currentMinutes: delay.currentMinutes, declaredMinutes: delay.declaredMinutes } : null,
      appts: appts
        .filter((a) => a.status !== 'annule')
        .map((a) => ({
          appt: a,
          shift: showShifts ? (shiftOf.get(a.id) ?? null) : null,
          canMark: a.startsAt <= now && ['confirme', 'non_confirme', 'honore', 'lapin'].includes(a.status),
          // Un lapin se pose jusqu'à 24 h après le RDV (ensuite il est marqué « honoré » tout seul).
          canLapin: a.startsAt <= now && (now.getTime() - a.startsAt.getTime() <= LAPIN_WINDOW_MS || a.status === 'lapin'),
        })),
      waitlist,
      clientLates: isToday ? await listPendingLates(db, { barberId: b.id, now, policy: deps.policy }) : [],
      autoAlerts,
      delayNotices: showShifts
        ? appts.flatMap((a) => {
            const s = shiftOf.get(a.id);
            return s?.needsNotice ? [{ appt: a, shift: s }] : [];
          })
        : [],
      earlier: isToday
        ? appts.flatMap((a) => {
            const s = shiftOf.get(a.id);
            return s?.canComeEarlierAt ? [{ appt: a, at: s.canComeEarlierAt }] : [];
          })
        : [],
      imprevu: imprevuAffected(appts, blocks),
      imprevuSending: await imprevuSending(db, imprevuAffected(appts, blocks).filter((a) => a.imprevuAt && !a.imprevuNotifiedAt)),
      blocks,
      defaults: { imprevuStart: isToday && nowClock < lastEnd ? nowClock : (hours[0]?.startTime.slice(0, 5) ?? '10:00'), imprevuEnd: lastEnd },
      flash,
      week: { today, nowMinutes: timeToMinutes(timeInput(now)), days: week },
    });
  }

  app.get('/ecran/barber/:id', async (req, reply) => {
    const t = await target(req, reply, canViewAgenda);
    if (!t) return reply;
    return send(reply, await planningHtml(t.p, t.b, (req.query as Form).jour, okFlash(req)));
  });

  /** Plage « jour + heures » du formulaire. */
  function readRange(f: Form): { day: string; start: Date; end: Date; wholeDay: boolean } | string {
    if (!validDay(f.jour)) return 'Jour invalide.';
    const wholeDay = f.journee === 'on';
    if (wholeDay) return { day: f.jour, start: parisDateTime(f.jour, 0), end: parisDateTime(addDays(f.jour, 1), 0), wholeDay };
    if (!f.debut || !f.fin || !CLOCK.test(f.debut) || !CLOCK.test(f.fin)) return 'Indique une heure de début et de fin.';
    const start = parisDateTime(f.jour, timeToMinutes(f.debut));
    const end = parisDateTime(f.jour, timeToMinutes(f.fin));
    if (!(start < end)) return 'La fin doit être après le début.';
    return { day: f.jour, start, end, wholeDay };
  }

  app.post('/ecran/barber/:id/retard', async (req, reply) => {
    const t = await target(req, reply, canOperateDay);
    if (!t) return reply;
    const kind = (req.body as Form).kind;
    if (!DELAY_KINDS.includes(kind as DelayKind)) return sendError(reply, 400, 'Erreur', 'Bouton inconnu.');
    await pressDelay(db, { barberId: t.b.id, kind: kind as DelayKind, now: deps.now(), groupingSeconds: deps.policy.delayGroupingSeconds });
    return backToDay(reply, t.b.id, undefined, 'retard');
  });

  app.post('/ecran/barber/:id/retard/prevenu', async (req, reply) => {
    const t = await target(req, reply, canOperateDay);
    if (!t) return reply;
    const f = req.body as Form;
    if (!isUuid(f.rdv)) return sendError(reply, 400, 'Erreur', 'RDV inconnu.');
    await markDelayNotified(db, { barberId: t.b.id, appointmentId: f.rdv, now: deps.now() });
    return backToDay(reply, t.b.id, f.jour, 'prevenu');
  });

  app.post('/ecran/barber/:id/retard-client', async (req, reply) => {
    const t = await target(req, reply, canOperateDay);
    if (!t) return reply;
    const f = req.body as Form;
    const choice = f.choix as LateDecision;
    const startsAtMs = Number(f.heure);
    if (!isUuid(f.rdv) || !Number.isFinite(startsAtMs) || !['je_le_prends', 'apres_le_suivant', 'reprend_rdv'].includes(choice)) {
      return sendError(reply, 400, 'Erreur', 'Choix inconnu.');
    }
    const ok = await decideClientLate(db, { barberId: t.b.id, appointmentId: f.rdv, startsAtMs, decision: choice, now: deps.now(), policy: deps.policy });
    if (!ok) return send(reply, await planningHtml(t.p, t.b, undefined, { kind: 'err', text: 'Trop tard : la place est gardée, ou tu as déjà répondu.' }), 409);
    return backToDay(reply, t.b.id, undefined, 'retard_client');
  });

  app.post('/ecran/barber/:id/bloquer', async (req, reply) => {
    const t = await target(req, reply, canOperateDay);
    if (!t) return reply;
    const f = req.body as Form;
    const r = readRange(f);
    if (typeof r === 'string') return send(reply, await planningHtml(t.p, t.b, f.jour, { kind: 'err', text: r }), 400);
    const res = await blockRange(db, { barberId: t.b.id, kind: r.wholeDay ? 'jour_off' : 'bloque', start: r.start, end: r.end, reason: f.raison ?? null });
    if (!res.ok) {
      const text =
        res.reason === 'rdv_existants'
          ? `Impossible : ${res.count} RDV sur cette plage. Utilise « Imprévu » pour prévenir ${res.count > 1 ? 'les clients' : 'le client'}.`
          : 'Plage invalide.';
      return send(reply, await planningHtml(t.p, t.b, f.jour, { kind: 'err', text }), 409);
    }
    return backToDay(reply, t.b.id, f.jour, 'bloque');
  });

  app.post('/ecran/barber/:id/debloquer', async (req, reply) => {
    const t = await target(req, reply, canOperateDay);
    if (!t) return reply;
    const f = req.body as Form;
    if (isUuid(f.bloc)) {
      const removed = await removeBlock(db, { barberId: t.b.id, blockId: f.bloc });
      // Du temps se libère : liste d'attente (5 créneaux au plus).
      if (removed) await enqueueFreedRange(db, { barberId: t.b.id, blockId: f.bloc, start: removed.startsAt, end: removed.endsAt, now: deps.now() });
    }
    return backToDay(reply, t.b.id, f.jour, 'debloque');
  });

  // Deux temps : on montre d'abord les RDV qui vont sauter, puis le barber confirme.
  app.post('/ecran/barber/:id/imprevu', async (req, reply) => {
    const t = await target(req, reply, canDeclareImprevu);
    if (!t) return reply;
    const f = req.body as Form;
    const r = readRange(f);
    if (typeof r === 'string') return send(reply, await planningHtml(t.p, t.b, f.jour, { kind: 'err', text: r }), 400);
    const now = deps.now();
    if (f.confirme !== '1') {
      const affected = await listAffected(db, { barberId: t.b.id, start: r.start, end: r.end, now });
      if (affected.length > 0) return send(reply, imprevuConfirmPage({ barberId: t.b.id, form: f, wholeDay: r.wholeDay, start: r.start, end: r.end, affected }));
    }
    const res = await applyImprevu(db, { barberId: t.b.id, start: r.start, end: r.end, now, reason: f.raison ?? null });
    return backToDay(reply, t.b.id, f.jour, res.ok && res.cancelled > 0 ? 'imprevu' : 'imprevu_vide');
  });

  app.post('/ecran/barber/:id/imprevu/prevenu', async (req, reply) => {
    const t = await target(req, reply, canDeclareImprevu);
    if (!t) return reply;
    const f = req.body as Form;
    if (!isUuid(f.rdv)) return sendError(reply, 400, 'Erreur', 'RDV inconnu.');
    if (!(await markCancelledNotified(db, { barberId: t.b.id, appointmentId: f.rdv, now: deps.now() }))) {
      await markImprevuNotified(db, { barberId: t.b.id, appointmentId: f.rdv });
    }
    return backToDay(reply, t.b.id, f.jour, 'prevenu');
  });

  app.post('/ecran/barber/:id/presence', async (req, reply) => {
    const t = await target(req, reply, canOperateDay);
    if (!t) return reply;
    const f = req.body as Form;
    if (!isUuid(f.rdv) || (f.resultat !== 'honore' && f.resultat !== 'lapin')) return sendError(reply, 400, 'Erreur', 'Choix inconnu.');
    const res = await setAttendance(db, { barberId: t.b.id, appointmentId: f.rdv, outcome: f.resultat, now: deps.now() });
    if (res !== 'ok') {
      const text = { introuvable: 'RDV introuvable.', trop_tot: 'Le RDV n’a pas encore commencé.', trop_tard: 'Trop tard pour un lapin : plus de 24 h après le RDV.', conflit: 'Un autre RDV a été pris sur ce créneau entre-temps.' }[res];
      return send(reply, await planningHtml(t.p, t.b, f.jour, { kind: 'err', text }), 409);
    }
    return backToDay(reply, t.b.id, f.jour, 'presence');
  });

  // -------------------------------------------------------------------------
  // Réglages
  // -------------------------------------------------------------------------

  async function settingsHtml(p: Principal, b: NonNullable<Awaited<ReturnType<typeof loadBarber>>>, flash: Flash | null, hoursInput?: Record<number, string>) {
    const [hours, list] = await Promise.all([loadWeekHours(db, b.id), listServices(db, b.id)]);
    return settingsPage({
      barber: b,
      canEditSchedule: canEditSchedule(p, b),
      canEditRenterProfile: canEditRenterProfile(p, b),
      canEditRenterReferral: canEditRenterReferral(p, b),
      viewerIsManager: p.role === 'gerant',
      hours,
      ...(hoursInput ? { hoursInput } : {}),
      services: list,
      renter: b,
      flash,
    });
  }

  const backToSettings = (reply: FastifyReply, id: string, ok: string) => reply.redirect(`/ecran/barber/${id}/reglages?ok=${ok}`, 303);

  app.get('/ecran/barber/:id/reglages', async (req, reply) => {
    const t = await target(req, reply, canViewAgenda);
    if (!t) return reply;
    return send(reply, await settingsHtml(t.p, t.b, okFlash(req)));
  });

  app.post('/ecran/barber/:id/horaires', async (req, reply) => {
    const t = await target(req, reply, canEditSchedule);
    if (!t) return reply;
    const f = req.body as Form;
    const week = new Map<number, Range[]>();
    const raw: Record<number, string> = {};
    for (let wd = 1; wd <= 7; wd++) {
      raw[wd] = f[`j${wd}`] ?? '';
      const parsed = parseRanges(raw[wd]!);
      if (!parsed.ok) {
        const label = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'][wd - 1];
        return send(reply, await settingsHtml(t.p, t.b, { kind: 'err', text: `${label} : ${parsed.error}` }, raw), 400);
      }
      week.set(wd, parsed.value);
    }
    await setWeekHours(db, t.b.id, week);
    return backToSettings(reply, t.b.id, 'horaires');
  });

  app.post('/ecran/barber/:id/reglages', async (req, reply) => {
    const t = await target(req, reply, canEditSchedule);
    if (!t) return reply;
    const f = req.body as Form;
    const c = checkBookingSettings(f.ecart ?? '', f.delai ?? '');
    if (!c.ok) return send(reply, await settingsHtml(t.p, t.b, { kind: 'err', text: c.error }), 400);
    await updateBookingSettings(db, t.b.id, c.value);
    return backToSettings(reply, t.b.id, 'reglages');
  });

  // Numéro perso et « T'es à l'heure ? » : le barber lui-même, ou le gérant pour un salarié.
  app.post('/ecran/barber/:id/verif', async (req, reply) => {
    const t = await target(req, reply, canOperateDay);
    if (!t) return reply;
    const c = checkDelayCheckSettings(req.body as Form);
    if (!c.ok) return send(reply, await settingsHtml(t.p, t.b, { kind: 'err', text: c.error }), 400);
    await updateDelayCheckSettings(db, t.b.id, c.value);
    return backToSettings(reply, t.b.id, 'verif');
  });

  app.post('/ecran/barber/:id/prestations', async (req, reply) => {
    const t = await target(req, reply, canEditSchedule);
    if (!t) return reply;
    const f = req.body as Form;
    const c = checkService(f.nom ?? '', f.duree ?? '', f.prix ?? '');
    if (!c.ok) return send(reply, await settingsHtml(t.p, t.b, { kind: 'err', text: c.error }), 400);
    const ok = await saveService(db, t.b.id, { ...c.value, serviceId: isUuid(f.id) ? f.id : null, active: f.actif === 'on' });
    if (!ok) return sendError(reply, 404, 'Erreur', 'Prestation introuvable.');
    return backToSettings(reply, t.b.id, 'prestation');
  });

  // Report d'un loueur : lui seul, jamais le gérant (§5).
  app.post('/ecran/barber/:id/report', async (req, reply) => {
    const t = await target(req, reply, canEditRenterReferral);
    if (!t) return reply;
    const f = req.body as Form;
    await updateRenterReferral(db, t.b.id, { send: f.envoyer === 'on', receive: f.recevoir === 'on' });
    return backToSettings(reply, t.b.id, 'report');
  });

  app.post('/ecran/barber/:id/fiche', async (req, reply) => {
    const t = await target(req, reply, canEditRenterProfile);
    if (!t) return reply;
    const c = checkRenterProfile(req.body as Form);
    if (!c.ok) return send(reply, await settingsHtml(t.p, t.b, { kind: 'err', text: c.error }), 400);
    await updateRenterProfile(db, t.b.id, c.value);
    return backToSettings(reply, t.b.id, 'fiche');
  });

  // -------------------------------------------------------------------------
  // Gérant : salon, équipe, liens
  // -------------------------------------------------------------------------

  async function salonHtml(p: Principal, flash: Flash | null) {
    const [salon] = await db.select().from(salons).where(eq(salons.id, p.salonId));
    const team = await db
      .select()
      .from(barbers)
      .where(and(eq(barbers.salonId, p.salonId), eq(barbers.active, true)))
      .orderBy(asc(barbers.firstName));
    const links = await db
      .select({ barberId: accessLinks.barberId, lastUsedAt: accessLinks.lastUsedAt })
      .from(accessLinks)
      .where(and(eq(accessLinks.salonId, p.salonId), eq(accessLinks.role, 'barber'), isNull(accessLinks.revokedAt)))
      .orderBy(desc(accessLinks.createdAt));
    const today = parisDate(deps.now());
    return salonPage({
      salon: salon!,
      team: await Promise.all(
        team.map(async (b) => {
          const link = links.find((l) => l.barberId === b.id);
          return {
            id: b.id,
            firstName: b.firstName,
            status: b.status,
            occupancyPercent: canViewOccupancy(p, b) ? (await occupancy(db, { barberId: b.id, fromDay: today, days: 7 })).percent : null,
            // Les liens d'un loueur ne regardent pas le gérant.
            link: b.status === 'loueur' ? null : link ? { active: true, lastUsedAt: link.lastUsedAt } : { active: false, lastUsedAt: null },
          };
        }),
      ),
      flash,
    });
  }

  app.post('/ecran/salon/fiche', async (req, reply) => {
    const p = await auth(req, reply);
    if (!p) return reply;
    if (!canEditSalon(p, p.salonId)) return sendError(reply, 403, 'Accès refusé', 'Seul le gérant modifie la fiche du salon.');
    const c = checkSalonProfile(req.body as Form);
    if (!c.ok) return send(reply, await salonHtml(p, { kind: 'err', text: c.error }), 400);
    await updateSalonProfile(db, p.salonId, c.value);
    return reply.redirect('/ecran?ok=fiche', 303);
  });

  app.post('/ecran/salon/report', async (req, reply) => {
    const p = await auth(req, reply);
    if (!p) return reply;
    if (!canEditSalon(p, p.salonId)) return sendError(reply, 403, 'Accès refusé', 'Seul le gérant règle le report du salon.');
    await updateSalonReferral(db, p.salonId, (req.body as Form).report === 'on');
    return reply.redirect('/ecran?ok=report', 303);
  });

  app.post('/ecran/salon/bilan', async (req, reply) => {
    const p = await auth(req, reply);
    if (!p) return reply;
    if (!canEditSalon(p, p.salonId)) return sendError(reply, 403, 'Accès refusé', 'Seul le gérant règle le bilan du salon.');
    const c = checkSummarySettings(req.body as Form);
    if (!c.ok) return send(reply, await salonHtml(p, { kind: 'err', text: c.error }), 400);
    await updateSummarySettings(db, p.salonId, c.value);
    return reply.redirect('/ecran?ok=bilan', 303);
  });

  app.post('/ecran/salon/liens', async (req, reply) => {
    const p = await auth(req, reply);
    if (!p) return reply;
    if (p.role !== 'gerant') return sendError(reply, 403, 'Accès refusé', 'Réservé au gérant.');
    const f = req.body as Form;
    const base = deps.publicBaseUrl ?? `${req.protocol}://${req.headers.host}`;

    if (f.action === 'moi') {
      const { id, token } = await createAccessLink(db, { role: 'gerant', salonId: p.salonId, revokeOthers: true });
      const session = makeSessionValue(deps.sessionSecret!, id, deps.now());
      reply.header('set-cookie', cookie(session.value, session.maxAgeSeconds));
      return send(reply, newLinkPage({ who: 'toi', url: linkUrl(base, token), personalPhone: null, backHref: '/ecran' }));
    }

    const b = await loadBarber(f.barber ?? '');
    if (!b || !canManageLinks(p, b)) return sendError(reply, 403, 'Accès refusé', 'Tu ne peux pas gérer l’accès de ce barber.');
    if (f.action === 'couper') {
      await revokeLinks(db, { role: 'barber', salonId: p.salonId, barberId: b.id });
      return reply.redirect('/ecran?ok=lien_coupe', 303);
    }
    if (f.action === 'nouveau') {
      const { token } = await createAccessLink(db, { role: 'barber', salonId: p.salonId, barberId: b.id, revokeOthers: true });
      return send(reply, newLinkPage({ who: b.firstName, url: linkUrl(base, token), personalPhone: b.personalPhone, backHref: '/ecran' }));
    }
    return sendError(reply, 400, 'Erreur', 'Action inconnue.');
  });
}
