/**
 * Routes de l'écran barber. Une personne, un lien ; les onglets dépendent du rôle.
 *
 *   GET  /b/:code                      ouvre la session (lien secret) puis renvoie vers /ecran
 *   POST /ecran/connexion              même chose avec le lien collé (app installée sur l'iPhone)
 *   GET  /ecran                        son planning, sans redirection (gérant qui ne coupe pas : Équipe)
 *   GET  /ecran/barber/:id[?jour=…]    planning du jour
 *   POST /ecran/barber/:id/…           retard, prévenu, bloquer, débloquer, imprévu, venu / lapin
 *   …    /ecran/barber/:id/ajouter     RDV saisi à la main
 *   …    /ecran/barber/:id/rdv/:rdv    le déplacer, l'annuler, « J'ai prévenu »
 *   GET  /ecran/reglages               ses propres réglages et son accès
 *   GET  /ecran/barber/:id/reglages    horaires, créneaux, prestations d'un membre de l'équipe
 *   GET  /ecran/equipe | /salon        gérant
 *   GET  /ecran/bilan                  gérant ; loueur (le sien)
 *   POST /ecran/coupe                  gérant : « Je coupe aussi » (sans aucun identifiant de barber)
 *   POST /ecran/mon-lien               chacun : renouveler son propre lien
 *   POST /ecran/salon/fiche | /report | /bilan | /liens | /depart    gérant
 *
 * Chaque page et chaque action revérifie les droits (permissions.ts) côté serveur : masquer un bouton
 * ne suffit pas.
 */
import { gzipSync } from 'node:zlib';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { blockRange, imprevuAffected, LAPIN_WINDOW_MS, loadPlanningDays, markImprevuNotified, occupancy, occupancyBetween, removeBlock, setAttendance } from '../agenda/day.js';
import { barberChangeSending } from '../agenda/barber-change.js';
import { adjustClientDuration, answerProposal, canFinish, DURATION_STEP, finishAppointment, listProposals } from '../agenda/durations.js';
import {
  addManualAppointment,
  cancelByBarber,
  findManualAppointment,
  listPendingChanges,
  markChangeNotified,
  moveByBarber,
  type ManualError,
} from '../agenda/manual.js';
import { listErasedCancellations } from '../privacy/erase.js';
import { bringBack, removeFromTeam, setManagerCuts } from '../agenda/staff.js';
import { bilan } from '../messages/fr.js';
import { isEmpty, loadFigures } from '../summary/figures.js';
import { currentSunday, periodEndingOn } from '../summary/period.js';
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
  parsePersonalPhone,
  parseRanges,
  saveService,
  checkSupplement,
  listSupplements,
  saveSupplement,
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
  ownBarberId,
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
  canManageMember,
  canOperateDay,
  canViewAgenda,
  canViewOccupancy,
  canViewOwnSummary,
  type TargetBarber,
} from './permissions.js';
import {
  accountPage,
  addAppointmentPage,
  bilanPage,
  blockedPage,
  errorPage,
  imprevuConfirmPage,
  loginPage,
  manualAppointmentPage,
  newLinkPage,
  OK_MESSAGES,
  planningPage,
  salonPage,
  settingsPage,
  teamPage,
  timeInput,
  type AccountView,
  type BilanWeek,
  type Flash,
  type Shell,
} from './views.js';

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

const MANUAL_ERRORS: Record<ManualError, string> = {
  prenom: 'Indique un prénom (40 caractères max).',
  prestation: 'Choisis une prestation.',
  date: 'Choisis aujourd’hui ou un jour à venir.',
  bloque: 'Ce créneau est bloqué.',
  pris: 'Il y a déjà un RDV sur ce créneau.',
  introuvable: 'Ce RDV n’est plus modifiable.',
};

const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
/** Suppléments cochés (« sup_<id> »). */
const chosenSupplements = (f: Form) =>
  Object.keys(f)
    .filter((k) => k.startsWith('sup_') && f[k] === 'on' && isUuid(k.slice(4)))
    .map((k) => k.slice(4));
const validDay = (v: unknown): v is string =>
  typeof v === 'string' && DAY.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().startsWith(v);

export async function webRoutes(app: FastifyInstance, deps: WebDeps): Promise<void> {
  const { db } = deps;

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 64 * 1024 }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(String(body))));
  });

  const send = (reply: FastifyReply, htmlText: string, code = 200) =>
    reply.code(code).header('cache-control', 'no-store').header('x-frame-options', 'DENY').type('text/html; charset=utf-8').send(htmlText);

  // Pages compressées : quatre fois moins à télécharger sur le téléphone.
  app.addHook('onSend', async (req, reply, payload) => {
    if (typeof payload !== 'string' || payload.length < 1024 || !/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) return payload;
    reply.header('content-encoding', 'gzip').header('vary', 'accept-encoding').removeHeader('content-length');
    return gzipSync(payload);
  });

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

  /** Note la dernière utilisation du lien sans faire attendre la page. */
  const markUsed = (req: FastifyRequest, linkId: string) =>
    void touchLink(db, linkId).catch((err) => req.log.warn({ err }, 'Dernière utilisation du lien non notée'));

  /** Qui est connecté (ou null après avoir envoyé la page d'erreur). */
  async function auth(req: FastifyRequest, reply: FastifyReply): Promise<Principal | null> {
    if (!deps.sessionSecret) {
      await sendError(reply, 503, 'Écran indisponible', 'L’écran barber n’est pas encore configuré (SESSION_SECRET).');
      return null;
    }
    const linkId = readSessionValue(deps.sessionSecret, readCookie(req.headers.cookie, SESSION_COOKIE), deps.now());
    const principal = linkId ? await findActiveLinkById(db, linkId) : null;
    if (!principal) {
      await send(reply, loginPage('Ouvre ton lien personnel Peuks pour accéder à ton écran. Si ton lien ne marche plus, demande-en un nouveau.'), 401);
      return null;
    }
    markUsed(req, principal.linkId);
    // Les 30 jours repartent à chaque ouverture (pas sur les envois de formulaire : « Nouveau lien »
    // pose lui-même son cookie).
    if (req.method === 'GET') openSession(reply, principal.linkId);
    return principal;
  }

  function openSession(reply: FastifyReply, linkId: string) {
    const session = makeSessionValue(deps.sessionSecret!, linkId, deps.now());
    reply.header('set-cookie', cookie(session.value, session.maxAgeSeconds));
  }

  /** En-tête (rôle) et onglets de la personne connectée. */
  async function shellFor(p: Principal): Promise<Shell> {
    if (p.role === 'barber') {
      const [b] = await db.select({ firstName: barbers.firstName, status: barbers.status }).from(barbers).where(eq(barbers.id, p.barberId!));
      return {
        who: b!.firstName,
        role: 'barber',
        tabs: [
          { id: 'planning', href: `/ecran/barber/${p.barberId}` },
          ...(b!.status === 'loueur' ? [{ id: 'bilan' as const, href: '/ecran/bilan' }] : []),
          { id: 'reglages', href: '/ecran/reglages' },
        ],
      };
    }
    const [salon] = await db.select({ name: salons.name }).from(salons).where(eq(salons.id, p.salonId));
    return {
      who: salon!.name,
      role: 'gérant',
      tabs: [
        ...(p.cuts ? [{ id: 'planning' as const, href: `/ecran/barber/${p.managerBarberId}` }] : []),
        { id: 'equipe', href: '/ecran/equipe' },
        { id: 'salon', href: '/ecran/salon' },
        { id: 'bilan', href: '/ecran/bilan' },
        { id: 'reglages', href: '/ecran/reglages' },
      ],
    };
  }

  /** Page réservée au gérant. */
  async function manager(req: FastifyRequest, reply: FastifyReply): Promise<Principal | null> {
    const p = await auth(req, reply);
    if (!p) return null;
    if (!canEditSalon(p, p.salonId)) {
      await sendError(reply, 403, 'Accès refusé', 'Réservé au gérant du salon.');
      return null;
    }
    return p;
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

  const badLink = 'Ce lien ne marche pas, ou il a été remplacé par un nouveau. Demande un nouveau lien.';

  /** Ouvre la session du lien `code`, ou renvoie l'écran de connexion. */
  async function connect(reply: FastifyReply, code: string) {
    if (!deps.sessionSecret) return sendError(reply, 503, 'Écran indisponible', 'L’écran barber n’est pas encore configuré.');
    const principal = await findActiveLinkByToken(db, code);
    if (!principal) return send(reply, loginPage(badLink), 404);
    await touchLink(db, principal.linkId);
    openSession(reply, principal.linkId);
    return reply.header('referrer-policy', 'no-referrer').redirect('/ecran', 303);
  }

  app.get('/b/:code', async (req, reply) => connect(reply, (req.params as { code: string }).code));

  // Lien collé dans l'app installée : l'adresse entière, ou seulement son code.
  app.post('/ecran/connexion', async (req, reply) => {
    const pasted = ((req.body as Form).lien ?? '').trim();
    const code = /\/b\/([A-Za-z0-9_-]+)/.exec(pasted)?.[1] ?? /[A-Za-z0-9_-]{20,100}/.exec(pasted)?.[0] ?? '';
    return connect(reply, code);
  });

  app.post('/ecran/deconnexion', async (_req, reply) =>
    reply.header('set-cookie', cookie('', 0)).redirect('/ecran', 303),
  );

  app.get('/ecran', async (req, reply) => {
    const p = await auth(req, reply);
    if (!p) return reply;
    const own = ownBarberId(p);
    const barber = own ? await loadBarber(own) : null;
    if (barber) return send(reply, await planningHtml(p, barber, (req.query as Form).jour, okFlash(req)));
    const ok = (req.query as Form).ok;
    return reply.redirect(`/ecran/equipe${ok && OK_MESSAGES[ok] ? `?ok=${ok}` : ''}`, 303);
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
    // Tout ce qui ne dépend de rien part en même temps : chaque aller-retour à la base retarde l'écran.
    const [week, delay, waitlist, shell, pendingLates, changes, erased, proposals] = await Promise.all([
      // La semaine contient le jour affiché : une seule lecture pour les deux onglets.
      loadPlanningDays(db, b.id, weekDays),
      loadDayDelay(db, b.id, day, now),
      listWaitlistForBarber(db, { barberId: b.id, from: parisDateTime(day, 0), to: parisDateTime(addDays(day, 1), 0), now }),
      shellFor(p),
      isToday ? listPendingLates(db, { barberId: b.id, now, policy: deps.policy }) : [],
      listPendingChanges(db, { barberId: b.id, now }),
      listErasedCancellations(db, b.id, now),
      listProposals(db, b.id),
    ]);
    const { appts, blocks, hours } = week.find((d) => d.day === day)!;
    const shiftOf = new Map(delay.shifts.map((s) => [s.id, s]));
    // La cascade a bougé aujourd'hui : clic de retard, ou décision sur le retard d'un client.
    const showShifts = isToday && delay.revision + delay.declaredMinutes > 0;
    const affected = imprevuAffected(appts, blocks);
    const [autoAlerts, sending, changesSending] = await Promise.all([
      showShifts ? alertsPending(db, { barberId: b.id, day, revision: delay.revision }) : false,
      imprevuSending(db, affected.filter((a) => a.imprevuAt && !a.imprevuNotifiedAt && !a.noWhatsApp)),
      barberChangeSending(db, changes),
    ]);
    const lastEnd = hours.length ? hours[hours.length - 1]!.endTime.slice(0, 5) : '19:00';
    const nowClock = timeInput(new Date(Math.floor(now.getTime() / 300_000) * 300_000));
    return planningPage({
      shell,
      own: ownBarberId(p) === b.id,
      barber: { id: b.id, firstName: b.firstName },
      day,
      isToday,
      prevDay: addDays(day, -1),
      nextDay: addDays(day, 1),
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
          canFinish: canFinish(a, now, shiftOf.get(a.id)?.shiftMinutes ?? 0),
        })),
      // La durée d'une prestation : seulement pour qui règle les horaires et les prix.
      proposals: proposals.filter((x) => x.clientId !== null || canEditSchedule(p, b)),
      waitlist,
      clientLates: pendingLates,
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
      imprevu: affected,
      imprevuSending: sending,
      changes,
      changesSending,
      erased,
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

  // -------------------------------------------------------------------------
  // RDV saisi à la main
  // -------------------------------------------------------------------------

  async function addHtml(p: Principal, b: TargetBarber & { firstName: string }, f: Form, flash: Flash | null) {
    const now = deps.now();
    const today = parisDate(now);
    const jour = validDay(f.jour) && f.jour >= today ? f.jour : today;
    const [services, extras, hours, shell] = await Promise.all([
      listServices(db, b.id),
      listSupplements(db, b.id),
      loadWeekHours(db, b.id),
      shellFor(p),
    ]);
    const opening = hours.find((h) => h.weekday === isoWeekday(jour))?.startTime.slice(0, 5) ?? '10:00';
    const nextQuarter = timeInput(new Date(Math.ceil(now.getTime() / 900_000) * 900_000));
    return addAppointmentPage({
      shell,
      own: ownBarberId(p) === b.id,
      barber: { id: b.id, firstName: b.firstName },
      today,
      services: services.filter((s) => s.active),
      supplements: extras.filter((s) => s.active),
      values: {
        supplements: chosenSupplements(f),
        prenom: f.prenom ?? '',
        prestation: f.prestation ?? '',
        jour,
        heure: f.heure && CLOCK.test(f.heure) ? f.heure : jour === today ? nextQuarter : opening,
        telephone: f.telephone ?? '',
      },
      flash,
    });
  }

  app.get('/ecran/barber/:id/ajouter', async (req, reply) => {
    const t = await target(req, reply, canOperateDay);
    if (!t) return reply;
    return send(reply, await addHtml(t.p, t.b, req.query as Form, null));
  });

  app.post('/ecran/barber/:id/ajouter', async (req, reply) => {
    const t = await target(req, reply, canOperateDay);
    if (!t) return reply;
    const f = req.body as Form;
    const refused = async (text: string, code: number) => send(reply, await addHtml(t.p, t.b, f, { kind: 'err', text }), code);
    if (!validDay(f.jour) || !f.heure || !CLOCK.test(f.heure)) return refused('Indique le jour et l’heure.', 400);
    const phone = parsePersonalPhone(f.telephone ?? '');
    if (!phone.ok) return refused(phone.error, 400);
    if (!isUuid(f.prestation)) return refused(MANUAL_ERRORS.prestation, 400);
    const result = await addManualAppointment(db, {
      barberId: t.b.id,
      serviceId: f.prestation,
      supplementIds: chosenSupplements(f),
      startsAt: parisDateTime(f.jour, timeToMinutes(f.heure)),
      firstName: f.prenom ?? '',
      phone: phone.value,
      now: deps.now(),
    });
    if (!result.ok) return refused(MANUAL_ERRORS[result.reason], 409);
    return backToDay(reply, t.b.id, f.jour, 'rdv_ajoute');
  });

  type ManualTarget = { p: Principal; b: TargetBarber & { firstName: string }; rdv: string };

  async function manualTarget(req: FastifyRequest, reply: FastifyReply): Promise<ManualTarget | null> {
    const t = await target(req, reply, canOperateDay);
    if (!t) return null;
    const rdv = (req.params as { rdv: string }).rdv;
    if (isUuid(rdv)) return { p: t.p, b: t.b, rdv };
    sendError(reply, 400, 'Erreur', 'RDV inconnu.');
    return null;
  }

  async function manualHtml(t: ManualTarget, flash: Flash | null, values?: { jour: string; heure: string }) {
    const [appt, shell] = await Promise.all([findManualAppointment(db, { barberId: t.b.id, appointmentId: t.rdv }), shellFor(t.p)]);
    if (!appt) return null;
    return manualAppointmentPage({
      shell,
      own: ownBarberId(t.p) === t.b.id,
      barberId: t.b.id,
      today: parisDate(deps.now()),
      appt,
      ...(values ? { values } : {}),
      flash,
    });
  }

  app.get('/ecran/barber/:id/rdv/:rdv', async (req, reply) => {
    const t = await manualTarget(req, reply);
    if (!t) return reply;
    const page = await manualHtml(t, null);
    return page ? send(reply, page) : sendError(reply, 404, 'Erreur', MANUAL_ERRORS.introuvable);
  });

  const changeOf = (t: ManualTarget) => ({ barberId: t.b.id, appointmentId: t.rdv, now: deps.now(), groupingSeconds: deps.policy.delayGroupingSeconds });

  app.post('/ecran/barber/:id/rdv/:rdv/deplacer', async (req, reply) => {
    const t = await manualTarget(req, reply);
    if (!t) return reply;
    const f = req.body as Form;
    if (!validDay(f.jour) || !f.heure || !CLOCK.test(f.heure)) return sendError(reply, 400, 'Erreur', 'Indique le jour et l’heure.');
    const result = await moveByBarber(db, { ...changeOf(t), startsAt: parisDateTime(f.jour, timeToMinutes(f.heure)) });
    if (result.ok) return backToDay(reply, t.b.id, f.jour, 'rdv_deplace');
    const page = await manualHtml(t, { kind: 'err', text: MANUAL_ERRORS[result.reason] }, { jour: f.jour, heure: f.heure });
    return page ? send(reply, page, 409) : sendError(reply, 404, 'Erreur', MANUAL_ERRORS.introuvable);
  });

  app.post('/ecran/barber/:id/rdv/:rdv/annuler', async (req, reply) => {
    const t = await manualTarget(req, reply);
    if (!t) return reply;
    const appt = await findManualAppointment(db, { barberId: t.b.id, appointmentId: t.rdv });
    const result = await cancelByBarber(db, changeOf(t));
    if (!result.ok || !appt) return sendError(reply, 404, 'Erreur', MANUAL_ERRORS.introuvable);
    return backToDay(reply, t.b.id, parisDate(appt.startsAt), 'rdv_annule');
  });

  app.post('/ecran/barber/:id/rdv/:rdv/prevenu', async (req, reply) => {
    const t = await manualTarget(req, reply);
    if (!t) return reply;
    await markChangeNotified(db, { barberId: t.b.id, appointmentId: t.rdv, now: deps.now() });
    return backToDay(reply, t.b.id, (req.body as Form).jour, 'prevenu');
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
      if (affected.length > 0) {
        const view = { shell: await shellFor(t.p), own: ownBarberId(t.p) === t.b.id, barberId: t.b.id };
        return send(reply, imprevuConfirmPage({ ...view, form: f, wholeDay: r.wholeDay, start: r.start, end: r.end, affected }));
      }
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
  // Durées : « Fini », −5 / +5 et durées proposées
  // -------------------------------------------------------------------------

  app.post('/ecran/barber/:id/fini', async (req, reply) => {
    const t = await target(req, reply, canOperateDay);
    if (!t) return reply;
    const f = req.body as Form;
    if (!isUuid(f.rdv)) return sendError(reply, 400, 'Erreur', 'RDV inconnu.');
    if (!(await finishAppointment(db, { barberId: t.b.id, appointmentId: f.rdv, now: deps.now() }))) {
      return send(reply, await planningHtml(t.p, t.b, f.jour, { kind: 'err', text: '« Fini » n’est plus possible sur ce RDV.' }), 409);
    }
    return backToDay(reply, t.b.id, f.jour, 'fini');
  });

  app.post('/ecran/barber/:id/duree', async (req, reply) => {
    const t = await target(req, reply, canOperateDay);
    if (!t) return reply;
    const f = req.body as Form;
    const delta = Number(f.delta);
    if (!isUuid(f.rdv) || Math.abs(delta) !== DURATION_STEP) return sendError(reply, 400, 'Erreur', 'Choix inconnu.');
    if (!(await adjustClientDuration(db, { barberId: t.b.id, appointmentId: f.rdv, delta }))) {
      return sendError(reply, 404, 'Erreur', 'RDV introuvable.');
    }
    return backToDay(reply, t.b.id, f.jour, 'duree');
  });

  app.post('/ecran/barber/:id/proposition', async (req, reply) => {
    const t = await target(req, reply, canOperateDay);
    if (!t) return reply;
    const f = req.body as Form;
    const clientId = isUuid(f.client) ? f.client : null;
    if (!isUuid(f.prestation) || (f.choix !== 'oui' && f.choix !== 'non') || (f.client && !clientId)) {
      return sendError(reply, 400, 'Erreur', 'Choix inconnu.');
    }
    // La durée d'une prestation se règle comme son prix : jamais par un salarié.
    if (!clientId && !canEditSchedule(t.p, t.b)) return sendError(reply, 403, 'Accès refusé', 'Les durées des prestations sont réglées par le gérant.');
    const done = await answerProposal(db, { barberId: t.b.id, serviceId: f.prestation, clientId, accept: f.choix === 'oui', now: deps.now() });
    if (!done) return sendError(reply, 404, 'Erreur', 'Cette proposition n’est plus d’actualité.');
    return f.retour === 'reglages' ? backToSettings(reply, t, 'proposition') : backToDay(reply, t.b.id, f.jour, 'proposition');
  });

  app.post('/ecran/barber/:id/supplements', async (req, reply) => {
    const t = await target(req, reply, canEditSchedule);
    if (!t) return reply;
    const f = req.body as Form;
    const c = checkSupplement(f.nom ?? '', f.duree ?? '', f.prix ?? '');
    if (!c.ok) return send(reply, await settingsHtml(t.p, t.b, { kind: 'err', text: c.error }), 400);
    const saved = await saveSupplement(db, t.b.id, { ...c.value, supplementId: isUuid(f.id) ? f.id : null, active: f.actif === 'on' });
    if (saved === 'introuvable') return sendError(reply, 404, 'Erreur', 'Supplément introuvable.');
    return backToSettings(reply, t, 'supplement');
  });

  // -------------------------------------------------------------------------
  // Réglages
  // -------------------------------------------------------------------------

  /** « Compte » : ce que la personne connectée règle pour elle-même. */
  async function accountView(p: Principal): Promise<AccountView> {
    if (p.role !== 'gerant') return { cutting: null };
    const [salon] = await db.select({ firstName: salons.managerFirstName }).from(salons).where(eq(salons.id, p.salonId));
    return { cutting: { cuts: p.cuts, linked: p.managerBarberId !== null, firstName: salon!.firstName } };
  }

  async function settingsHtml(p: Principal, b: NonNullable<Awaited<ReturnType<typeof loadBarber>>>, flash: Flash | null, hoursInput?: Record<number, string>) {
    const own = ownBarberId(p) === b.id;
    const [hours, list, extras, proposals, shell, account] = await Promise.all([
      loadWeekHours(db, b.id),
      listServices(db, b.id),
      listSupplements(db, b.id),
      canEditSchedule(p, b) ? listProposals(db, b.id) : [],
      shellFor(p),
      own ? accountView(p) : null,
    ]);
    return settingsPage({
      shell,
      own,
      account,
      barber: b,
      canEditSchedule: canEditSchedule(p, b),
      canEditRenterProfile: canEditRenterProfile(p, b),
      canEditRenterReferral: canEditRenterReferral(p, b),
      hours,
      ...(hoursInput ? { hoursInput } : {}),
      services: list,
      supplements: extras,
      proposals,
      renter: b,
      flash,
    });
  }

  /** Ses réglages : ceux de sa fiche de barber s'il en a une, sinon (gérant qui ne coupe pas) son accès seul. */
  async function ownSettingsHtml(p: Principal, flash: Flash | null) {
    const own = ownBarberId(p);
    const b = own ? await loadBarber(own) : null;
    if (b) return settingsHtml(p, b, flash);
    return accountPage({ shell: await shellFor(p), account: await accountView(p), flash });
  }

  app.get('/ecran/reglages', async (req, reply) => {
    const p = await auth(req, reply);
    if (!p) return reply;
    return send(reply, await ownSettingsHtml(p, okFlash(req)));
  });

  const backToSettings = (reply: FastifyReply, t: { p: Principal; b: { id: string } }, ok: string) =>
    reply.redirect(`${ownBarberId(t.p) === t.b.id ? '/ecran/reglages' : `/ecran/barber/${t.b.id}/reglages`}?ok=${ok}`, 303);

  app.get('/ecran/barber/:id/reglages', async (req, reply) => {
    const t = await target(req, reply, canViewAgenda);
    if (!t) return reply;
    if (ownBarberId(t.p) === t.b.id) {
      const ok = (req.query as Form).ok;
      return reply.redirect(`/ecran/reglages${ok && OK_MESSAGES[ok] ? `?ok=${ok}` : ''}`, 303);
    }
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
    return backToSettings(reply, t, 'horaires');
  });

  app.post('/ecran/barber/:id/reglages', async (req, reply) => {
    const t = await target(req, reply, canEditSchedule);
    if (!t) return reply;
    const f = req.body as Form;
    const c = checkBookingSettings(f.ecart ?? '', f.delai ?? '');
    if (!c.ok) return send(reply, await settingsHtml(t.p, t.b, { kind: 'err', text: c.error }), 400);
    await updateBookingSettings(db, t.b.id, c.value);
    return backToSettings(reply, t, 'reglages');
  });

  // Numéro perso et « T'es à l'heure ? » : le barber lui-même, ou le gérant pour un salarié.
  app.post('/ecran/barber/:id/verif', async (req, reply) => {
    const t = await target(req, reply, canOperateDay);
    if (!t) return reply;
    const c = checkDelayCheckSettings(req.body as Form);
    if (!c.ok) return send(reply, await settingsHtml(t.p, t.b, { kind: 'err', text: c.error }), 400);
    await updateDelayCheckSettings(db, t.b.id, c.value);
    return backToSettings(reply, t, 'verif');
  });

  app.post('/ecran/barber/:id/prestations', async (req, reply) => {
    const t = await target(req, reply, canEditSchedule);
    if (!t) return reply;
    const f = req.body as Form;
    const c = checkService(f.nom ?? '', f.duree ?? '', f.prix ?? '');
    if (!c.ok) return send(reply, await settingsHtml(t.p, t.b, { kind: 'err', text: c.error }), 400);
    const saved = await saveService(db, t.b.id, { ...c.value, serviceId: isUuid(f.id) ? f.id : null, active: f.actif === 'on' });
    if (saved === 'introuvable') return sendError(reply, 404, 'Erreur', 'Prestation introuvable.');
    if (saved === 'derniere') {
      const text = 'Garde au moins une prestation active, sinon les clients ne peuvent plus réserver avec ce barber.';
      return send(reply, await settingsHtml(t.p, t.b, { kind: 'err', text }), 400);
    }
    return backToSettings(reply, t, 'prestation');
  });

  // Report d'un loueur : lui seul, jamais le gérant (§5).
  app.post('/ecran/barber/:id/report', async (req, reply) => {
    const t = await target(req, reply, canEditRenterReferral);
    if (!t) return reply;
    const f = req.body as Form;
    await updateRenterReferral(db, t.b.id, { send: f.envoyer === 'on', receive: f.recevoir === 'on' });
    return backToSettings(reply, t, 'report');
  });

  app.post('/ecran/barber/:id/fiche', async (req, reply) => {
    const t = await target(req, reply, canEditRenterProfile);
    if (!t) return reply;
    const c = checkRenterProfile(req.body as Form);
    if (!c.ok) return send(reply, await settingsHtml(t.p, t.b, { kind: 'err', text: c.error }), 400);
    await updateRenterProfile(db, t.b.id, c.value);
    return backToSettings(reply, t, 'fiche');
  });

  // -------------------------------------------------------------------------
  // Gérant : équipe, salon
  // -------------------------------------------------------------------------

  const salonTeam = (salonId: string) => db.select().from(barbers).where(eq(barbers.salonId, salonId)).orderBy(asc(barbers.firstName));

  async function teamHtml(p: Principal, flash: Flash | null) {
    const [[salon], everyone, links, shell] = await Promise.all([
      db.select().from(salons).where(eq(salons.id, p.salonId)),
      salonTeam(p.salonId),
      db
      .select({ barberId: accessLinks.barberId, lastUsedAt: accessLinks.lastUsedAt })
      .from(accessLinks)
      .where(and(eq(accessLinks.salonId, p.salonId), eq(accessLinks.role, 'barber'), isNull(accessLinks.revokedAt)))
      .orderBy(desc(accessLinks.createdAt)),
      shellFor(p),
    ]);
    const today = parisDate(deps.now());
    const percentOf = async (b: (typeof everyone)[number]) =>
      canViewOccupancy(p, b) ? (await occupancy(db, { barberId: b.id, fromDay: today, days: 7 })).percent : null;

    const listed = everyone.filter((b) => b.active && b.id !== p.managerBarberId);
    const percents = await Promise.all(listed.map(percentOf));
    const team = [];
    const chairs = [];
    for (const [i, b] of listed.entries()) {
      if (b.status === 'loueur') {
        // D'un loueur : prénom et occupation, rien d'autre (ni identifiant, ni lien).
        chairs.push({ firstName: b.firstName, occupancyPercent: percents[i]! });
      } else {
        const link = links.find((l) => l.barberId === b.id);
        team.push({
          id: b.id,
          firstName: b.firstName,
          status: b.status,
          occupancyPercent: percents[i]!,
          link: link ? { active: true, lastUsedAt: link.lastUsedAt } : { active: false, lastUsedAt: null },
        });
      }
    }
    return teamPage({
      shell,
      team,
      chairs,
      gone: everyone.filter((b) => !b.active && b.id !== p.managerBarberId && canManageMember(p, b)).map((b) => ({ id: b.id, firstName: b.firstName })),
      // Le report du salon ne concerne que ses salariés, ses apprentis et le gérant qui coupe.
      referral: team.length > 0 || (p.cuts && chairs.length > 0) ? salon!.colleagueReferralEnabled : null,
      flash,
    });
  }

  async function salonHtml(p: Principal, flash: Flash | null) {
    const [[salon], shell] = await Promise.all([db.select().from(salons).where(eq(salons.id, p.salonId)), shellFor(p)]);
    return salonPage({ shell, salon: salon!, flash });
  }

  app.get('/ecran/equipe', async (req, reply) => {
    const p = await manager(req, reply);
    if (!p) return reply;
    return send(reply, await teamHtml(p, okFlash(req)));
  });

  app.get('/ecran/salon', async (req, reply) => {
    const p = await manager(req, reply);
    if (!p) return reply;
    return send(reply, await salonHtml(p, okFlash(req)));
  });

  // -------------------------------------------------------------------------
  // Bilan à l'écran (gérant ; loueur, le sien)
  // -------------------------------------------------------------------------

  /** La semaine en cours et la précédente, comptées comme le bilan du dimanche. */
  function weeks() {
    const sunday = currentSunday(deps.now());
    return [
      { label: 'Cette semaine', sunday },
      { label: 'Semaine dernière', sunday: addDays(sunday, -7) },
    ].map((w) => {
      const period = periodEndingOn(w.sunday);
      return { label: w.label, period, periode: bilan.periode(parisDate(period.from), parisDate(new Date(period.to.getTime() - 1))) };
    });
  }

  const figuresOf = (barberIds: string[], period: { from: Date; to: Date }) =>
    loadFigures(db, { barberIds, period, lateCancelHours: deps.policy.lateCancelHours });

  // Tout part en même temps : semaine par semaine et barber par barber, le bilan prenait plus d'une seconde.
  async function managerWeeks(p: Principal): Promise<BilanWeek[]> {
    const everyone = await salonTeam(p.salonId);
    const mine = p.cuts ? p.managerBarberId : null;
    const members = everyone.filter((b) => b.status !== 'loueur');
    const renters = everyone.filter((b) => b.status === 'loueur' && b.active);
    const alone = mine !== null && members.every((b) => b.id === mine);
    return Promise.all(
      weeks().map(async ({ label, period, periode }): Promise<BilanWeek> => {
        const [total, me, occupied] = await Promise.all([
          alone ? null : figuresOf(members.map((b) => b.id), period),
          mine ? figuresOf([mine], period) : null,
          Promise.all(renters.map((b) => occupancyBetween(db, { barberId: b.id, ...period }))),
        ]);
        return {
          label,
          periode,
          team: total && (members.some((b) => b.active) || !isEmpty(total)) ? total : null,
          me: alone ? null : me,
          own: alone ? me : null,
          chairs: renters.map((b, i) => ({ firstName: b.firstName, occupancyPercent: occupied[i]!.percent })),
        };
      }),
    );
  }

  async function ownWeeks(barberId: string): Promise<BilanWeek[]> {
    return Promise.all(
      weeks().map(async ({ label, period, periode }): Promise<BilanWeek> => {
        return { label, periode, team: null, me: null, own: await figuresOf([barberId], period), chairs: [] };
      }),
    );
  }

  async function managerBilanHtml(p: Principal, flash: Flash | null) {
    const [[salon], shell, list] = await Promise.all([
      db.select({ managerPhone: salons.managerPhone, summaryTime: salons.summaryTime }).from(salons).where(eq(salons.id, p.salonId)),
      shellFor(p),
      managerWeeks(p),
    ]);
    return bilanPage({ shell, weeks: list, settings: salon!, flash });
  }

  app.get('/ecran/bilan', async (req, reply) => {
    const p = await auth(req, reply);
    if (!p) return reply;
    if (p.role === 'gerant') return send(reply, await managerBilanHtml(p, okFlash(req)));
    const b = await loadBarber(p.barberId!);
    if (!b || !canViewOwnSummary(p, b)) return sendError(reply, 403, 'Accès refusé', 'Ton bilan t’arrive sur WhatsApp le dimanche.');
    return send(reply, bilanPage({ shell: await shellFor(p), weeks: await ownWeeks(b.id), settings: null, flash: okFlash(req) }));
  });

  // -------------------------------------------------------------------------
  // Gérant : formulaires
  // -------------------------------------------------------------------------

  app.post('/ecran/salon/fiche', async (req, reply) => {
    const p = await manager(req, reply);
    if (!p) return reply;
    const c = checkSalonProfile(req.body as Form);
    if (!c.ok) return send(reply, await salonHtml(p, { kind: 'err', text: c.error }), 400);
    await updateSalonProfile(db, p.salonId, c.value);
    return reply.redirect('/ecran/salon?ok=fiche', 303);
  });

  app.post('/ecran/salon/report', async (req, reply) => {
    const p = await manager(req, reply);
    if (!p) return reply;
    await updateSalonReferral(db, p.salonId, (req.body as Form).report === 'on');
    return reply.redirect('/ecran/equipe?ok=report', 303);
  });

  app.post('/ecran/salon/bilan', async (req, reply) => {
    const p = await manager(req, reply);
    if (!p) return reply;
    const c = checkSummarySettings(req.body as Form);
    if (!c.ok) return send(reply, await managerBilanHtml(p, { kind: 'err', text: c.error }), 400);
    await updateSummarySettings(db, p.salonId, c.value);
    return reply.redirect('/ecran/bilan?ok=bilan', 303);
  });

  const baseUrl = (req: FastifyRequest) => deps.publicBaseUrl ?? `${req.protocol}://${req.headers.host}`;

  /** Le membre de l'équipe visé par un formulaire du gérant (jamais un loueur, jamais sa propre fiche). */
  async function member(req: FastifyRequest, reply: FastifyReply) {
    const p = await manager(req, reply);
    if (!p) return null;
    const b = await loadBarber((req.body as Form).barber ?? '');
    if (!b || !canManageMember(p, b)) {
      await sendError(reply, 403, 'Accès refusé', 'Tu ne peux pas gérer ce barber.');
      return null;
    }
    return { p, b };
  }

  app.post('/ecran/salon/liens', async (req, reply) => {
    const t = await member(req, reply);
    if (!t) return reply;
    const { p, b } = t;
    const action = (req.body as Form).action;
    if (action === 'couper') {
      await revokeLinks(db, { role: 'barber', salonId: p.salonId, barberId: b.id });
      return reply.redirect('/ecran/equipe?ok=lien_coupe', 303);
    }
    if (action === 'nouveau') {
      if (!b.active) return sendError(reply, 409, 'Impossible', 'Il ne travaille plus ici : fais-le revenir d’abord.');
      const { token } = await createAccessLink(db, { role: 'barber', salonId: p.salonId, barberId: b.id, revokeOthers: true });
      const view = { shell: await shellFor(p), active: 'equipe' as const, who: b.firstName, url: linkUrl(baseUrl(req), token) };
      return send(reply, newLinkPage({ ...view, personalPhone: b.personalPhone, backHref: '/ecran/equipe' }));
    }
    return sendError(reply, 400, 'Erreur', 'Action inconnue.');
  });

  app.post('/ecran/salon/depart', async (req, reply) => {
    const t = await member(req, reply);
    if (!t) return reply;
    const action = (req.body as Form).action;
    if (action === 'revient') {
      await bringBack(db, t.b.id);
      return reply.redirect('/ecran/equipe?ok=revient', 303);
    }
    if (action !== 'parti') return sendError(reply, 400, 'Erreur', 'Action inconnue.');
    const res = await removeFromTeam(db, { barberId: t.b.id, now: deps.now() });
    if (!res.ok) {
      const view = { shell: await shellFor(t.p), active: 'equipe' as const, barberId: t.b.id, backHref: '/ecran/equipe' };
      return send(reply, blockedPage({ ...view, title: `Départ de ${t.b.firstName}`, upcoming: res.upcoming }), 409);
    }
    return reply.redirect('/ecran/equipe?ok=parti', 303);
  });

  // « Je coupe aussi » : aucun identifiant de barber n'est lu dans le formulaire.
  app.post('/ecran/coupe', async (req, reply) => {
    const p = await manager(req, reply);
    if (!p) return reply;
    const f = req.body as Form;
    const cuts = f.actif === 'on';
    const res = await setManagerCuts(db, { salonId: p.salonId, cuts, firstName: f.prenom ?? null, now: deps.now() });
    if (res.ok) return reply.redirect(`/ecran/reglages?ok=${cuts ? 'coupe_oui' : 'coupe_non'}`, 303);
    if ('error' in res) return send(reply, await ownSettingsHtml(p, { kind: 'err', text: res.error }), 400);
    const view = { shell: await shellFor(p), active: 'reglages' as const, barberId: p.managerBarberId!, backHref: '/ecran/reglages' };
    return send(reply, blockedPage({ ...view, title: 'Je ne coupe plus', upcoming: res.upcoming }), 409);
  });

  // Son propre lien : l'ancien est coupé partout, cet appareil reste connecté.
  app.post('/ecran/mon-lien', async (req, reply) => {
    const p = await auth(req, reply);
    if (!p) return reply;
    const { id, token } = await createAccessLink(db, { role: p.role, salonId: p.salonId, barberId: p.barberId, revokeOthers: true });
    openSession(reply, id);
    const view = { shell: await shellFor(p), active: 'reglages' as const, who: 'toi', url: linkUrl(baseUrl(req), token) };
    return send(reply, newLinkPage({ ...view, personalPhone: null, backHref: '/ecran/reglages' }));
  });
}
