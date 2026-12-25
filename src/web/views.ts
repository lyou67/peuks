/**
 * Pages de l'écran barber (HTML pour mobile, généré par le serveur, sans framework).
 * Textes de l'écran = pour le barber et le gérant. Les textes envoyés aux CLIENTS (messages
 * pré-remplis des liens wa.me) restent dans src/messages/fr.ts.
 */
import type { PlanningAppt, PlanningBlock } from '../agenda/day.js';
import type { DurationProposal } from '../agenda/durations.js';
import { MANUAL_NAME_MAX, type ManualAppointment, type PendingChange } from '../agenda/manual.js';
import type { UpcomingForBarber } from '../agenda/staff.js';
import type { Figures } from '../summary/figures.js';
import { minutesLabel, type PendingLate } from '../delays/client-late.js';
import type { Shift } from '../agenda/delays.js';
import { formatRanges, SERVICE_NAME_MAX, SLOT_STEPS } from '../agenda/settings.js';
import { addDays, parisDate, parisParts } from '../agenda/time.js';
import type { WaitlistLine } from '../waitlist/entries.js';
import { bilan as bilanFr, duree, fr, heure, jourLong, majuscule, prix, quand } from '../messages/fr.js';
import { html, page, postButton, Raw } from './html.js';
import { ICONS } from './icons.js';

export interface Flash {
  kind: 'ok' | 'err';
  text: string;
}

/** Messages de succès après une action (codes fixes passés dans l'URL : ?ok=…). */
export const OK_MESSAGES: Record<string, string> = {
  retard: 'Retard enregistré.',
  prevenu: 'Noté : client prévenu.',
  bloque: 'Créneau bloqué.',
  debloque: 'Blocage supprimé.',
  imprevu: 'Imprévu enregistré : Peuks prévient les clients.',
  imprevu_vide: 'Plage fermée : aucun client à prévenir.',
  presence: 'Noté.',
  horaires: 'Horaires enregistrés.',
  reglages: 'Réglages enregistrés.',
  retard_client: 'Réponse envoyée au client.',
  verif: 'Réglages enregistrés.',
  prestation: 'Prestation enregistrée.',
  fiche: 'Fiche enregistrée.',
  bilan: 'Réglages enregistrés.',
  report: 'Réglages enregistrés.',
  lien_coupe: 'Accès retiré.',
  parti: 'Noté : il n’est plus proposé aux clients.',
  revient: 'Il est de retour. Envoie-lui un nouveau lien.',
  coupe_oui: 'Tu coupes aussi.',
  coupe_non: 'Tu ne coupes plus.',
  rdv_ajoute: 'RDV ajouté.',
  rdv_deplace: 'RDV déplacé.',
  rdv_annule: 'RDV annulé.',
  fini: 'Noté.',
  duree: 'Durée enregistrée.',
  proposition: 'Noté.',
  supplement: 'Supplément enregistré.',
};

const icon = (name: keyof typeof ICONS) => new Raw(ICONS[name]);

const flashBox = (f: Flash | null) =>
  !f ? null : f.kind === 'ok' ? html`<div class="toast" role="status">${icon('check')}Enregistré</div>` : html`<div class="banner err" role="alert">${f.text}</div>`;

const back = (href: string, label: string, aria = label) => html`<a class="hbtn" href="${href}" aria-label="${aria}">${icon('left')}${label}</a>`;

const tabs = (name: string, list: [string, string][], force?: string) =>
  html`<div class="seg" role="tablist" data-tabs="${name}" ${force ? html`data-force="${force}"` : null}>${list.map(
    ([id, label]) => html`<button type="button" role="tab" data-tab="${id}">${label}</button>`,
  )}</div>`;

const waLink = (waId: string | null, text: string) =>
  waId ? html`<a class="btn green" target="_blank" rel="noopener" href="${`https://wa.me/${waId}?text=${encodeURIComponent(text)}`}">Ouvrir WhatsApp</a>` : html`<span class="muted">numéro inconnu</span>`;

const hhmm = (d: Date) => {
  const p = parisParts(d);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};

const BLOCK_LABEL = { bloque: 'Bloqué', jour_off: 'Jour off', imprevu: 'Imprévu' } as const;

// ---------------------------------------------------------------------------
// Cadre commun : rôle en haut, onglets en bas
// ---------------------------------------------------------------------------

export type TabId = 'planning' | 'equipe' | 'salon' | 'bilan' | 'reglages';

const TAB_LABELS: Record<TabId, [keyof typeof ICONS, string]> = {
  planning: ['calendar', 'Mon planning'],
  equipe: ['users', 'Équipe'],
  salon: ['store', 'Salon'],
  bilan: ['chart', 'Bilan'],
  reglages: ['settings', 'Réglages'],
};

/** Qui est connecté, et ses onglets (ils dépendent de son rôle). */
export interface Shell {
  /** Nom du salon (gérant) ou prénom (barber). */
  who: string;
  role: 'gérant' | 'barber';
  tabs: { id: TabId; href: string }[];
}

/** Montrée seulement une fois connecté, sur iPhone, hors de l'app (voir theme.ts). */
const installHint = html`<div class="banner" id="installer" hidden><p><b>Garde Peuks sur ton écran d'accueil.</b><br>Dans Safari, touche Partager, puis « Sur l'écran d'accueil ».</p><button type="button" class="light full">Compris</button></div>`;

function screen(shell: Shell, v: { active: TabId; title: string; body: Raw; left?: Raw | null }): string {
  const nav = html`<nav class="tabbar">${shell.tabs.map(
    (t) => html`<a href="${t.href}" class="${t.id === v.active ? 'on' : ''}" ${t.id === v.active ? html`aria-current="page"` : null}><i aria-hidden="true">${icon(TAB_LABELS[t.id][0])}</i>${TAB_LABELS[t.id][1]}</a>`,
  )}</nav>`;
  return page(
    `Peuks · ${v.title}`,
    html`${installHint}${v.body}`,
    { title: shell.who, role: shell.role, left: v.left ?? null },
    { app: true, noZoom: true, nav },
  );
}

export const errorPage = (title: string, text: string) =>
  page(title, html`<div class="card">${text}</div><a class="btn light full" href="/ecran">Retour à l'accueil</a>`, { title }, { app: true });

/**
 * Pas connecté (ou lien qui ne marche plus). Dans l'app installée sur l'iPhone, un lien touché dans
 * WhatsApp s'ouvre dans Safari : on se reconnecte en collant le lien ici.
 */
export const loginPage = (text: string) =>
  page(
    'Connexion',
    html`<div class="card">${text}</div>
    <div class="card"><h2>Colle ton lien</h2>
      <p class="muted">Dans WhatsApp, appuie longtemps sur ton lien Peuks, « Copier », puis colle-le ici.</p>
      <form method="post" action="/ecran/connexion" class="stack">
        <input type="text" name="lien" placeholder="https://…/b/…" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" required aria-label="Ton lien Peuks">
        <button class="full">Me connecter</button>
      </form></div>`,
    { title: 'Peuks' },
    { app: true },
  );

// ---------------------------------------------------------------------------
// Planning du jour
// ---------------------------------------------------------------------------

/** « Coupe + Barbe + Contour » : la prestation et les suppléments du RDV. */
const serviceLabel = (a: { serviceName: string | null; supplementNames: string | null }) =>
  [a.serviceName, a.supplementNames].filter(Boolean).join(' + ');

/** Une ligne par durée proposée, avec ses deux réponses. */
function proposalRows(base: string, proposals: DurationProposal[], fields: Record<string, string>) {
  return proposals.map((p) => {
    const who = p.clientId ? `${p.clientFirstName ?? 'Client'}, ${p.serviceName}` : p.serviceName;
    const ids = { ...fields, prestation: p.serviceId, ...(p.clientId ? { client: p.clientId } : {}) };
    return html`<div class="item"><p><b>${who}</b> : ${duree(p.current)} → <b>${duree(p.proposed)}</b>${p.clientId ? html` <span class="muted">(pour ce client seulement)</span>` : null}</p>
      <div class="row">${postButton(`${base}/proposition`, `Passer à ${duree(p.proposed)}`, { ...ids, choix: 'oui' }, '')}${postButton(`${base}/proposition`, 'Ignorer', { ...ids, choix: 'non' }, 'light')}</div></div>`;
  });
}

export interface PlanningView {
  shell: Shell;
  /** Son propre planning (onglet « Mon planning »), ou celui d'un membre de l'équipe (« Équipe »). */
  own: boolean;
  barber: { id: string; firstName: string };
  day: string;
  isToday: boolean;
  prevDay: string;
  nextDay: string;
  hours: { startTime: string; endTime: string }[];
  delay: { currentMinutes: number; declaredMinutes: number } | null;
  appts: { appt: PlanningAppt; shift: Shift | null; canMark: boolean; canLapin: boolean; canFinish: boolean }[];
  /** Durées proposées d'après les « Fini » (celles que la personne connectée peut valider). */
  proposals: DurationProposal[];
  /** Liste d'attente visible pour les plages de ce barber ce jour-là. */
  waitlist: WaitlistLine[];
  /** Clients qui ont annoncé un retard et attendent la réponse du barber. */
  clientLates: PendingLate[];
  /** Les alertes de retard vont partir toutes seules (délai de regroupement en cours). */
  autoAlerts: boolean;
  delayNotices: { appt: PlanningAppt; shift: Shift }[];
  earlier: { appt: PlanningAppt; at: Date }[];
  imprevu: PlanningAppt[];
  /** RDV annulés pour imprévu dont le message est en train de partir. */
  imprevuSending: Set<string>;
  /** RDV saisis à la main, déplacés ou annulés, dont le client n'est pas encore prévenu. */
  changes: PendingChange[];
  changesSending: Set<string>;
  /** RDV à venir annulés parce que le client a fait effacer ses données. */
  erased: { startsAt: Date }[];
  blocks: PlanningBlock[];
  defaults: { imprevuStart: string; imprevuEnd: string };
  flash: Flash | null;
  week: WeekView;
}

export interface WeekView {
  today: string;
  nowMinutes: number;
  days: { day: string; hours: { startTime: string; endTime: string }[]; appts: PlanningAppt[]; blocks: PlanningBlock[] }[];
}

/** Minutes depuis minuit (heure de Paris) de cet instant, bornées à la journée `day`. */
const minutesIn = (d: Date, day: string) => {
  const date = parisDateOf(d);
  if (date < day) return 0;
  if (date > day) return 1440;
  const p = parisParts(d);
  return p.hour * 60 + p.minute;
};
const clockMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const clockLabel = (m: number) => `${Math.floor(m / 60)}h${m % 60 === 0 ? '' : String(m % 60).padStart(2, '0')}`;
const shortDay = (day: string) => `${Number(day.slice(8))}/${day.slice(5, 7)}`;
/** Pixels par minute dans la grille de la semaine (30 min = 48 px). */
const PX = 1.6;

function weekPanel(base: string, w: WeekView) {
  const monday = w.days[0]!.day;
  const shown = (d: WeekView['days'][number]) => d.appts.filter((a) => a.status !== 'annule');
  const spans = w.days.flatMap((d) => [
    ...d.hours.map((h): [number, number] => [clockMinutes(h.startTime), clockMinutes(h.endTime)]),
    ...shown(d).map((a): [number, number] => [minutesIn(a.startsAt, d.day), minutesIn(a.endsAt, d.day)]),
  ]);
  const min = Math.floor((spans.length ? Math.min(...spans.map((x) => x[0])) : 540) / 60) * 60;
  const max = Math.ceil((spans.length ? Math.max(...spans.map((x) => x[1])) : 1140) / 60) * 60;
  const box = (from: number, to: number) => {
    const a = Math.max(from, min);
    const b = Math.min(to, max);
    return b > a ? `top:${(a - min) * PX}px;height:${(b - a) * PX}px` : null;
  };
  const height = `height:${(max - min) * PX}px`;
  const hourMarks = Array.from({ length: (max - min) / 60 }, (_, i) => min + i * 60);
  const href = (day: string) => `${base}?jour=${day}`;

  return html`<div class="datebar"><a class="btn light" href="${href(addDays(monday, -7))}" aria-label="Semaine précédente">${icon('left')}</a>
    <div class="mid"><b class="ub">Semaine du ${shortDay(monday)}</b></div>
    <a class="btn light" href="${href(addDays(monday, 7))}" aria-label="Semaine suivante">${icon('right')}</a></div>
    ${w.days.some((d) => d.day === w.today) ? null : html`<p><a class="btn light full" href="${base}">Cette semaine</a></p>`}
    <div class="week"><div class="wgrid"><div class="wh wc"></div>
      ${w.days.map(
        (d, i) => html`<a class="wh ${d.day === w.today ? 'today' : ''}" href="${href(d.day)}" data-goto="jour">${WEEKDAYS[i]!.slice(0, 3)}<span>${shortDay(d.day)}</span></a>`,
      )}
      <div class="wt" style="${height}">${hourMarks.map((m) => html`<span style="top:${(m - min) * PX}px">${clockLabel(m)}</span>`)}</div>
      ${w.days.map(
        (d) => html`<div class="wd ${d.day === w.today ? 'today' : ''}" style="${height}" ${
          d.day >= w.today ? html`data-add="${`${base}/ajouter?jour=${d.day}`}" data-min="${min}" data-px="${PX}"` : null
        }>
          ${d.hours.map((h) => {
            const st = box(clockMinutes(h.startTime), clockMinutes(h.endTime));
            return st ? html`<div class="open" style="${st}"></div>` : null;
          })}
          ${d.blocks.map((b) => {
            const st = box(minutesIn(b.startsAt, d.day), minutesIn(b.endsAt, d.day));
            return st
              ? html`<a class="ev block" style="${st}" href="${href(d.day)}" data-goto="jour"><span><b>${BLOCK_LABEL[b.kind]}</b></span>${b.kind === 'jour_off' ? null : html`<span>${heure(b.startsAt)}–${heure(b.endsAt)}</span>`}</a>`
              : null;
          })}
          ${shown(d).map((a) => {
            const st = box(minutesIn(a.startsAt, d.day), minutesIn(a.endsAt, d.day));
            const cls = a.status === 'non_confirme' ? 'warn' : a.status === 'lapin' ? 'block' : '';
            return st
              ? html`<a class="ev ${cls}" style="${st}" href="${href(d.day)}" data-goto="jour"><span><b>${heure(a.startsAt)}</b> ${a.clientFirstName ?? 'Client'}</span><span>${a.serviceName ?? ''}</span></a>`
              : null;
          })}
          ${d.day === w.today && w.nowMinutes >= min && w.nowMinutes <= max ? html`<div class="now" style="top:${(w.nowMinutes - min) * PX}px"></div>` : null}
        </div>`,
      )}
    </div></div>
    <p class="muted">Touche une place libre pour ajouter un RDV.</p>`;
}

/** Trous d'au moins 15 min dans les horaires du jour (ni RDV ni blocage). */
function freeGaps(v: PlanningView): { from: number; to: number }[] {
  const busy = [...v.appts.map((x) => x.appt), ...v.blocks]
    .map((x): [number, number] => [minutesIn(x.startsAt, v.day), minutesIn(x.endsAt, v.day)])
    .sort((a, b) => a[0] - b[0]);
  return v.hours.flatMap((h) => {
    const out: { from: number; to: number }[] = [];
    let at = clockMinutes(h.startTime);
    const end = clockMinutes(h.endTime);
    for (const [s, e] of busy) {
      if (e <= at || s >= end) continue;
      if (s - at >= 15) out.push({ from: at, to: s });
      at = Math.max(at, e);
    }
    if (end - at >= 15) out.push({ from: at, to: end });
    return out;
  });
}

function statusPill(status: string) {
  const [cls, label] =
    status === 'confirme' ? ['ok', 'confirmé']
    : status === 'non_confirme' ? ['warn', 'non confirmé']
    : status === 'honore' ? ['ok', 'venu']
    : status === 'lapin' ? ['bad', 'lapin']
    : status === 'annule' ? ['bad', 'annulé']
    : ['', 'en attente'];
  return html`<span class="badge ${cls!}">${label!}</span>`;
}

export function planningPage(v: PlanningView): string {
  const base = `/ecran/barber/${v.barber.id}`;
  const q = (extra: Record<string, string> = {}) => ({ jour: v.day, ...extra });
  const name = (a: PlanningAppt) => a.clientFirstName ?? 'Client';
  const canAdd = v.day >= v.week.today;
  const addHref = (from?: number) => `${base}/ajouter?jour=${v.day}${from === undefined ? '' : `&heure=${clock(from)}`}`;

  const delayCard = v.delay
    ? html`<div class="card ${v.delay.currentMinutes > 0 ? 'warn' : ''}"><h2>Retard</h2>
        <div class="delay ub ${v.delay.currentMinutes > 0 ? 'late' : ''}">${v.delay.currentMinutes > 0 ? `${v.delay.currentMinutes} min` : "À l'heure"}</div>
        ${v.delay.declaredMinutes > 0 && v.delay.currentMinutes === 0 ? html`<div class="muted">Les ${v.delay.declaredMinutes} min déclarées ont été absorbées par un trou du planning.</div>` : null}
        <div class="delaybtns">
          ${postButton(`${base}/retard`, '+10', { kind: 'plus_10' }, 'amber')}
          ${postButton(`${base}/retard`, '+20', { kind: 'plus_20' }, 'amber')}
          ${postButton(`${base}/retard`, '−10', { kind: 'moins_10' }, 'light')}
          ${postButton(`${base}/retard`, "À l'heure", { kind: 'a_l_heure' }, 'light text')}
        </div></div>`
    : null;

  const clientLateCards = v.clientLates.map((l) => {
    const choose = (label: string, choix: string, cls: string) =>
      postButton(`${base}/retard-client`, label, { rdv: l.appointmentId, heure: String(l.startsAt.getTime()), choix }, cls);
    return html`<div class="card warn"><h2>${l.clientFirstName ?? 'Un client'} a ${minutesLabel(l.minutes)} min de retard</h2>
      <p class="muted">RDV de ${heure(l.startsAt)}. Sans réponse de ta part dans les 5 min, sa place est gardée.</p>
      <div class="stack">
        ${choose('Je le prends', 'je_le_prends', 'green full')}
        ${choose('Il passe après le suivant', 'apres_le_suivant', 'light full')}
        ${choose('Il reprend RDV (annule)', 'reprend_rdv', 'outline-red full')}
      </div></div>`;
  });

  // Pendant le délai de regroupement, Peuks écrit lui-même aux clients reliés à WhatsApp ; les
  // autres sont à prévenir par le barber tout de suite.
  const byPeuks = v.autoAlerts ? v.delayNotices.filter((n) => !n.appt.noWhatsApp) : [];
  const byHand = v.autoAlerts ? v.delayNotices.filter((n) => n.appt.noWhatsApp) : v.delayNotices;
  const earlier = v.autoAlerts ? v.earlier.filter((e) => e.appt.noWhatsApp) : v.earlier;
  const noticeCard = html`${
    byPeuks.length > 0
      ? html`<div class="card"><h2>Peuks prévient tes clients</h2>
          <p class="muted">Le message part dans 2 minutes environ. Tu peux encore changer le retard d'ici là.</p>
          ${byPeuks.map(({ appt, shift }) => html`<div class="item"><p><b>${name(appt)}</b> · ${heure(appt.startsAt)} → <span class="late">${heure(shift.newStartsAt)}</span></p></div>`)}</div>`
      : null
  }${
    byHand.length + earlier.length > 0
      ? html`<div class="card warn"><h2>À prévenir (retard de plus de 10 min)</h2>
        <p class="muted">Peuks n'a pas prévenu ces clients : ouvre WhatsApp (le message est prêt), envoie, puis coche « J’ai prévenu ».</p>
        ${byHand.map(
          ({ appt, shift }) => html`<div class="item"><p><b>${name(appt)}</b> · ${heure(appt.startsAt)} → <span class="late">${heure(shift.newStartsAt)}</span></p>
            <div class="row">${waLink(appt.clientWaId, fr.barberEcrit.retard(appt.clientFirstName, appt.startsAt, shift.newStartsAt))}
            ${postButton(`${base}/retard/prevenu`, 'J’ai prévenu', q({ rdv: appt.id }), 'light')}</div></div>`,
        )}
        ${earlier.map(
          ({ appt, at }) => html`<div class="item"><p><b>${name(appt)}</b> peut venir à ${heure(at)} <span class="muted">(prévenu +${appt.notifiedShiftMinutes} min, pas d'obligation)</span></p>
            <div class="row">${waLink(appt.clientWaId, fr.barberEcrit.plusTot(appt.clientFirstName, at))}</div></div>`,
        )}</div>`
      : null
  }`;

  const changeLine = (c: PendingChange) => (c.kind === 'annule' ? `RDV de ${quand(c.from)} annulé` : `RDV de ${quand(c.from)} déplacé à ${quand(c.startsAt)}`);
  const changesCard =
    v.changes.length === 0
      ? null
      : html`<div class="card warn"><h2>${v.changes.every((c) => v.changesSending.has(c.id)) ? 'Peuks prévient ton client' : 'À prévenir toi-même'}</h2>
          ${v.changes.map(
            (c) => html`<div class="item"><p><b>${c.clientFirstName ?? 'Client'}</b> · ${changeLine(c)}</p>
              ${
                v.changesSending.has(c.id)
                  ? html`<div class="muted">Le message part dans 2 minutes environ.</div>`
                  : html`<div class="row">${waLink(
                      c.clientWaId,
                      c.kind === 'annule' ? fr.barberEcrit.annule(c.clientFirstName, c.from) : fr.barberEcrit.deplace(c.clientFirstName, c.from, c.startsAt),
                    )}${postButton(`${base}/rdv/${c.id}/prevenu`, 'J’ai prévenu', q(), 'light')}</div>`
              }</div>`,
          )}</div>`;

  const erasedCard =
    v.erased.length === 0
      ? null
      : html`<div class="card warn"><h2>Annulé par le client</h2>
          ${v.erased.map((a) => html`<div class="item"><p><b>${quand(a.startsAt)}</b> · il a fait effacer ses infos, la place est libre.</p></div>`)}</div>`;

  const imprevuList = v.imprevu.map(
    (a) => html`<div class="item"><p><b>${name(a)}</b> · ${heure(a.startsAt)}${a.serviceName ? ` · ${a.serviceName}` : ''}</p>
      ${
        a.imprevuNotifiedAt
          ? html`<div class="muted">Prévenu · RDV annulé</div>`
          : v.imprevuSending.has(a.id)
            ? html`<div class="muted">RDV annulé. Peuks est en train de le prévenir…</div>`
            : html`<div class="row">${waLink(a.clientWaId, fr.barberEcrit.imprevu(a.clientFirstName, a.startsAt, v.isToday))}
              ${postButton(`${base}/imprevu/prevenu`, a.imprevuAt ? 'J’ai prévenu' : 'Prévenu (annule le RDV)', q({ rdv: a.id }), a.imprevuAt ? 'light' : 'red')}</div>`
      }</div>`,
  );
  const imprevuCard =
    v.imprevu.length === 0
      ? null
      : v.imprevu.some((a) => !a.imprevuNotifiedAt)
        ? html`<div class="card warn"><h2>Imprévu : clients à prévenir</h2>
          ${v.imprevu.some((a) => !a.imprevuNotifiedAt && !v.imprevuSending.has(a.id))
            ? html`<p class="muted">Peuks n'a pas pu prévenir certains clients : ouvre WhatsApp (le message est prêt), envoie, puis coche « J’ai prévenu ».</p>`
            : null}${imprevuList}</div>`
        : html`<details class="card"><summary class="muted">Imprévu : ${v.imprevu.length} client(s) prévenu(s)</summary>${imprevuList}</details>`;

  /** « Fini » et la durée propre à ce client. */
  const durationRows = (appt: PlanningAppt, canFinish: boolean) => {
    const minutes = appt.clientMinutes ?? appt.serviceMinutes;
    const step = (label: string, delta: number) => postButton(`${base}/duree`, label, q({ rdv: appt.id, delta: String(delta) }), 'light');
    return html`${
      canFinish
        ? html`<div class="stack" style="margin-top:12px">${postButton(`${base}/fini`, 'Fini', q({ rdv: appt.id }), 'light full')}</div>`
        : appt.finishedAt
          ? html`<div class="muted" style="margin-top:8px">Fini${appt.measuredMinutes === null ? '' : ` en ${duree(appt.measuredMinutes)}`}</div>`
          : null
    }${
      appt.linked && minutes !== null && ['confirme', 'non_confirme', 'honore'].includes(appt.status)
        ? html`<details><summary class="muted">Durée pour ${name(appt)} : ${duree(minutes)}</summary>
            <div class="row">${step('−5 min', -5)}${step('+5 min', 5)}</div>
            <div class="muted" style="margin-top:8px">Pour ses prochains RDV. Le prix ne change pas, et il n'en est pas informé.</div></details>`
        : null
    }`;
  };

  const proposalsCard =
    v.proposals.length === 0
      ? null
      : html`<div class="card"><h2>Durées à revoir</h2><p class="muted">D'après tes derniers « Fini ». Rien ne change sans ton accord.</p>
          ${proposalRows(base, v.proposals, { jour: v.day })}</div>`;

  const apptCard = ({ appt, shift, canMark, canLapin, canFinish }: PlanningView['appts'][number]) => html`<div class="card"><div class="rdv">
      <div class="when">${
        shift && shift.shiftMinutes > 0 ? html`<s>${heure(appt.startsAt)}</s><small>${heure(shift.newStartsAt)}</small>` : heure(appt.startsAt)
      }</div>
      <div class="grow"><b>${name(appt)}</b><div class="muted">${appt.serviceName ? `${serviceLabel(appt)} · ` : ''}${prix(appt.priceCents)}${appt.referredFromName ? ` · ${fr.report.reporteDepuis(appt.referredFromName)}` : ''}</div>${statusPill(appt.status)}${
        appt.noWhatsApp ? html` <span class="badge">pas de rappel</span>` : null
      }</div></div>
      ${
        appt.manual && (appt.status === 'confirme' || appt.status === 'non_confirme')
          ? html`<a class="btn light full" style="margin-top:12px" href="${`${base}/rdv/${appt.id}`}">Déplacer ou annuler</a>`
          : null
      }
      ${
        canMark
          ? html`<div class="row" style="margin-top:12px">
            ${postButton(`${base}/presence`, 'Venu', q({ rdv: appt.id, resultat: 'honore' }), appt.status === 'honore' ? 'green' : 'light')}
            ${canLapin ? postButton(`${base}/presence`, 'Lapin', q({ rdv: appt.id, resultat: 'lapin' }), appt.status === 'lapin' ? 'red' : 'light') : null}</div>`
          : null
      }${durationRows(appt, canFinish)}</div>`;

  const timeline = [
    ...v.appts.map((x) => ({ at: minutesIn(x.appt.startsAt, v.day), node: apptCard(x) })),
    ...freeGaps(v).map((g) => {
      const label = `Libre ${clockLabel(g.from)} – ${clockLabel(g.to)}`;
      return { at: g.from, node: canAdd ? html`<a class="gap" href="${addHref(g.from)}">${label} <b>+</b></a>` : html`<div class="gap">${label}</div>` };
    }),
  ].sort((a, b) => a.at - b.at);

  const apptList = html`${v.appts.length === 0 ? html`<div class="card muted" style="text-align:center">Aucun RDV ce jour-là.</div>` : null}${timeline.map((t) => t.node)}`;

  /** Matin / après-midi / soir, d'après l'heure de début de la plage demandée. */
  const plageName = (e: WaitlistLine) => {
    const h = parisParts(e.wantedFrom).hour;
    return h < 12 ? 'matin' : h < 17 ? 'après-midi' : 'soir';
  };
  const waitlistCard =
    v.waitlist.length === 0
      ? null
      : html`<div class="card"><h2>Liste d'attente (${v.waitlist.length})</h2>
          ${v.waitlist.map(
            (e) => html`<div class="item"><p><b>${e.clientFirstName ?? 'Client'}</b>${e.serviceName ? ` · ${e.serviceName}` : ''} · ${plageName(e)}${
              e.anyBarber ? ' · peu importe le barber' : ''
            }${e.status === 'proposee' ? ' · offre en cours' : ''}</p></div>`,
          )}
          <div class="muted">Dès qu'une place se libère, les 3 premiers sont prévenus par WhatsApp.</div></div>`;

  const blocksBanner = v.blocks.map(
    (b) => html`<div class="banner row"><div class="grow"><b>${BLOCK_LABEL[b.kind]}</b> · ${b.kind === 'jour_off' ? 'toute la journée' : `${heure(b.startsAt)} – ${heure(b.endsAt)}`}${b.reason ? html` <span class="muted">(${b.reason})</span>` : null}</div>
      ${postButton(`${base}/debloquer`, 'Supprimer', q({ bloc: b.id }), 'light')}</div>`,
  );

  const timeFields = (start: string, end: string, required = false) =>
    html`<div class="times">${[
      { name: 'debut', label: 'De', value: start },
      { name: 'fin', label: 'à', value: end },
    ].map(
      (f) => html`<label class="tf">${f.label}<span class="tfw"><input type="time" name="${f.name}" step="300" value="${f.value}" ${required ? html`required` : null}></span></label>`,
    )}</div>`;

  const panels = html`<div class="actions">
      <button type="button" class="light" data-open="p-bloquer" aria-expanded="false">+ Bloquer un créneau</button>
      <button type="button" class="light" data-open="p-imprevu" aria-expanded="false">Déclarer un imprévu</button></div>
    <div class="card" id="p-bloquer" hidden><h2>Bloquer</h2>
      <form method="post" action="${`${base}/bloquer`}" class="stack">
        <input type="hidden" name="jour" value="${v.day}">
        ${timeFields('', '', false)}
        <label class="sw"><input type="checkbox" name="journee"> Toute la journée (jour off)</label>
        <label>Raison (facultatif, pour toi)<input type="text" name="raison" maxlength="100" placeholder="Ex. rendez-vous perso"></label>
        <button class="full">Bloquer</button>
        <div class="muted">Impossible s'il y a déjà un RDV : utilise alors « Imprévu ».</div>
      </form></div>
    <div class="card" id="p-imprevu" hidden><h2>Imprévu</h2>
      <form method="post" action="${`${base}/imprevu`}" class="stack">
        <input type="hidden" name="jour" value="${v.day}">
        ${timeFields(v.defaults.imprevuStart, v.defaults.imprevuEnd)}
        <label class="sw"><input type="checkbox" name="journee"> Toute la journée</label>
        <div class="muted">Plus personne ne pourra réserver sur cette plage. S'il y a des RDV, tu les verras avant de confirmer.</div>
        <button class="red full">Déclarer un imprévu</button>
      </form></div>`;

  const dayPanel = html`<div class="datebar"><a class="btn light" href="${`${base}?jour=${v.prevDay}`}" aria-label="Jour précédent">${icon('left')}</a>
      <div class="mid"><b class="ub">${majuscule(jourLong(v.day))}</b><span class="badge">${v.hours.length ? formatRanges(v.hours) : 'Pas d’horaires ce jour-là'}</span></div>
      <a class="btn light" href="${`${base}?jour=${v.nextDay}`}" aria-label="Jour suivant">${icon('right')}</a></div>
    ${v.isToday ? null : html`<p><a class="btn light full" href="${base}">Aujourd'hui</a></p>`}
    ${clientLateCards}${delayCard}${noticeCard}${changesCard}${erasedCard}${imprevuCard}${blocksBanner}${proposalsCard}
    ${canAdd ? html`<a class="btn full" href="${addHref()}">+ Ajouter un RDV</a>` : null}
    ${apptList}${waitlistCard}${panels}`;

  return screen(v.shell, {
    active: v.own ? 'planning' : 'equipe',
    title: v.barber.firstName,
    left: v.own ? null : back('/ecran/equipe', 'Équipe', 'Retour à l’équipe'),
    body: html`${v.own ? null : html`<h3>Planning de ${v.barber.firstName}</h3>`}
    ${tabs('planning', [['jour', 'Jour'], ['semaine', 'Semaine']], v.flash ? 'jour' : undefined)}
    ${flashBox(v.flash)}
    <div data-panel="jour">${dayPanel}</div>
    <div data-panel="semaine" hidden>${weekPanel(base, v.week)}</div>`,
  });
}

/** « Ces RDV vont être annulés » : dernière étape avant d'envoyer les messages d'imprévu. */
export function imprevuConfirmPage(v: {
  shell: Shell;
  own: boolean;
  barberId: string;
  form: Record<string, string | undefined>;
  wholeDay: boolean;
  start: Date;
  end: Date;
  affected: { startsAt: Date; clientFirstName: string | null; serviceName: string | null; noWhatsApp: boolean }[];
}): string {
  const base = `/ecran/barber/${v.barberId}`;
  const day = v.form.jour ?? '';
  const n = v.affected.length;
  const fields: Record<string, string> = { jour: day, confirme: '1' };
  for (const k of ['debut', 'fin', 'journee', 'raison'] as const) {
    const value = v.form[k];
    if (value) fields[k] = value;
  }
  return screen(v.shell, {
    active: v.own ? 'planning' : 'equipe',
    title: 'Imprévu',
    body: html`<div class="card warn"><h2>${n > 1 ? `${n} RDV vont être annulés` : '1 RDV va être annulé'}</h2>
      <p class="muted">${majuscule(jourLong(day))}, ${v.wholeDay ? 'toute la journée' : `${heure(v.start)} – ${heure(v.end)}`}. Peuks écrit à chaque client tout de suite, pour lui proposer un autre créneau.${
        v.affected.some((a) => a.noWhatsApp) ? ' Sauf ceux « sans WhatsApp » : à toi de les prévenir.' : ''
      }</p>
      ${v.affected.map((a) => html`<div class="item"><p><b>${a.clientFirstName ?? 'Client'}</b> · ${heure(a.startsAt)}${a.serviceName ? ` · ${a.serviceName}` : ''}${a.noWhatsApp ? ' · sans WhatsApp' : ''}</p></div>`)}
      </div>
      <div class="stack">
        ${postButton(`${base}/imprevu`, 'Annuler ces RDV et prévenir', fields, 'red full')}
        <a class="btn light full" href="${`${base}?jour=${day}`}">Ne rien faire</a>
      </div>`,
  });
}

export const timeInput = hhmm;

// ---------------------------------------------------------------------------
// RDV saisi à la main : ajouter, déplacer, annuler
// ---------------------------------------------------------------------------

const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

const dayAndTime = (day: string, time: string, today: string) => html`<div class="times">
  <label class="tf">Jour<input type="date" name="jour" value="${day}" min="${today}" required></label>
  <label class="tf">Heure<input type="time" name="heure" step="300" value="${time}" required></label></div>`;

export function addAppointmentPage(v: {
  shell: Shell;
  own: boolean;
  barber: { id: string; firstName: string };
  today: string;
  services: { id: string; name: string; durationMinutes: number; priceCents: number }[];
  supplements: { id: string; name: string; durationMinutes: number; priceCents: number }[];
  values: { prenom: string; prestation: string; jour: string; heure: string; telephone: string; supplements: string[] };
  flash: Flash | null;
}): string {
  const base = `/ecran/barber/${v.barber.id}`;
  const chosen = v.services.some((s) => s.id === v.values.prestation) ? v.values.prestation : v.services[0]?.id;
  return screen(v.shell, {
    active: v.own ? 'planning' : 'equipe',
    title: 'Nouveau RDV',
    left: back(`${base}?jour=${v.values.jour}`, 'Retour'),
    body: html`${flashBox(v.flash)}
    <div class="card"><h2>${v.own ? 'Nouveau RDV' : `Nouveau RDV avec ${v.barber.firstName}`}</h2>
      <form method="post" action="${`${base}/ajouter`}" class="stack">
        <label>Prénom<input type="text" name="prenom" maxlength="${MANUAL_NAME_MAX}" value="${v.values.prenom}" autocomplete="off" required></label>
        <div><div class="muted">Prestation</div><div class="chips">${v.services.map(
          (s) => html`<label><input type="radio" name="prestation" value="${s.id}" ${s.id === chosen ? html`checked` : null} required><span>${s.name} · ${duree(s.durationMinutes)}</span></label>`,
        )}</div></div>
        ${
          v.supplements.length === 0
            ? null
            : html`<div><div class="muted">Suppléments</div><div class="chips">${v.supplements.map(
                (s) => html`<label><input type="checkbox" name="${`sup_${s.id}`}" ${v.values.supplements.includes(s.id) ? html`checked` : null}><span>${s.name}${s.durationMinutes ? ` · +${duree(s.durationMinutes)}` : ''}</span></label>`,
              )}</div></div>`
        }
        ${dayAndTime(v.values.jour, v.values.heure, v.today)}
        <label>Numéro (facultatif)<input type="tel" name="telephone" inputmode="tel" value="${v.values.telephone}" placeholder="06 12 34 56 78" autocomplete="off"></label>
        <div class="muted">Préviens ton client : son numéro est gardé dans Peuks pour ses RDV. Il ne reçoit des rappels que s'il a déjà écrit sur le WhatsApp Peuks.</div>
        <button class="full">Ajouter le RDV</button>
      </form></div>`,
  });
}

export function manualAppointmentPage(v: {
  shell: Shell;
  own: boolean;
  barberId: string;
  today: string;
  appt: ManualAppointment;
  values?: { jour: string; heure: string };
  flash: Flash | null;
}): string {
  const base = `/ecran/barber/${v.barberId}`;
  const a = v.appt;
  const day = parisDate(a.startsAt);
  const who = a.clientFirstName ?? 'Client';
  return screen(v.shell, {
    active: v.own ? 'planning' : 'equipe',
    title: 'RDV',
    left: back(`${base}?jour=${day}`, 'Retour'),
    body: html`${flashBox(v.flash)}
    <div class="card"><div class="name">${who}</div>
      <div class="muted">${majuscule(jourLong(day))} à ${heure(a.startsAt)}${a.serviceName ? ` · ${serviceLabel(a)}` : ''} · ${prix(a.priceCents)}</div>
      ${a.clientWaId ? html`<div class="muted">+${a.clientWaId}</div>` : null}
      ${a.linked ? null : html`<span class="badge">pas de rappel</span>`}</div>
    <div class="card"><h2>Déplacer</h2>
      <form method="post" action="${`${base}/rdv/${a.id}/deplacer`}" class="stack">
        ${dayAndTime(v.values?.jour ?? day, v.values?.heure ?? hhmm(a.startsAt), v.today)}
        <button class="full">Déplacer</button>
      </form></div>
    <div class="stack">
      <div class="muted">${a.linked ? 'Peuks le prévient sur WhatsApp. S’il ne peut pas, tu le verras sur ton planning.' : 'Peuks ne peut pas lui écrire : à toi de le prévenir.'}</div>
      <div class="full">${postButton(`${base}/rdv/${a.id}/annuler`, 'Annuler le RDV', {}, 'outline-red', `Annuler le RDV de ${who} ?`)}</div></div>`,
  });
}

// ---------------------------------------------------------------------------
// Réglages d'un barber
// ---------------------------------------------------------------------------

const WEEKDAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const NOTICE_CHOICES = [0, 30, 60, 120, 180, 1440];

export interface SettingsView {
  shell: Shell;
  /** Ses propres réglages (avec « Compte »), ou ceux d'un membre de l'équipe vus par le gérant. */
  own: boolean;
  account: AccountView | null;
  barber: {
    id: string;
    firstName: string;
    status: string;
    slotStepMinutes: number;
    minBookingNoticeMinutes: number;
    personalPhone: string | null;
    delayCheckEnabled: boolean;
    delayCheckDays: number[];
    colleagueReferralEnabled: boolean;
    colleagueReceiveEnabled: boolean;
  };
  canEditSchedule: boolean;
  canEditRenterProfile: boolean;
  canEditRenterReferral: boolean;
  hours: { weekday: number; startTime: string; endTime: string }[];
  /** Saisie refusée à réafficher telle quelle (horaires). */
  hoursInput?: Record<number, string>;
  services: { id: string; name: string; durationMinutes: number; priceCents: number; active: boolean }[];
  supplements: { id: string; name: string; durationMinutes: number; priceCents: number; active: boolean }[];
  /** Durées proposées, pour qui peut les valider (vide sinon). */
  proposals: DurationProposal[];
  renter: { paymentMethods: string | null; displayedPrices: string | null; childMinAge: number | null; latePolicy: string | null };
  flash: Flash | null;
}

const euros = (cents: number) => (cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2).replace('.', ','));

export function settingsPage(v: SettingsView): string {
  const base = `/ecran/barber/${v.barber.id}`;
  const dayValue = (wd: number) => v.hoursInput?.[wd] ?? formatRanges(v.hours.filter((h) => h.weekday === wd));
  const ro = !v.canEditSchedule;

  const hoursCard = html`<p class="muted" style="margin-top:12px">La coupure = la pause. Vendredi : pense à la pause de la prière.</p>
    <form method="post" action="${`${base}/horaires`}">
      ${WEEKDAYS.map(
        (label, i) => html`<div class="card day"><div class="row"><h2 class="grow" style="margin:0">${label}</h2>
          <span class="ui" hidden><label class="sw"><span class="state muted"></span><input type="checkbox" class="open-sw" aria-label="${`${label} ouvert`}" ${ro ? html`disabled` : null}></label></span></div>
          <input type="text" name="${`j${i + 1}`}" value="${dayValue(i + 1)}" placeholder="Ex. 10h-13h, 14h-19h (vide = fermé)" aria-label="${label}" ${ro ? html`disabled` : null}>
          <div class="ranges"></div><button type="button" class="light pause" hidden style="margin-bottom:12px">+ Pause</button></div>`,
      )}
      ${ro ? null : html`<button class="full">Enregistrer les horaires</button>`}
    </form>`;

  const delays = [...new Set([...NOTICE_CHOICES, v.barber.minBookingNoticeMinutes])].sort((a, b) => a - b);
  const choice = (name: string, value: number, label: string, on: boolean) =>
    html`<label><input type="radio" name="${name}" value="${value}" ${on ? html`checked` : null} ${ro ? html`disabled` : null}><span>${label}</span></label>`;
  const bookingCard = html`<div class="card"><h2>Créneaux proposés</h2>
    <form method="post" action="${`${base}/reglages`}" id="booking">
      <div>Un créneau toutes les</div>
      <div class="chips">${SLOT_STEPS.map((s) => choice('ecart', s, `${s} min`, s === v.barber.slotStepMinutes))}</div>
      <div>Délai minimum avant un RDV</div>
      <div class="chips">${delays.map((s) => choice('delai', s, s === 0 ? '0 min' : s % 60 === 0 ? `${s / 60} h` : `${s} min`, s === v.barber.minBookingNoticeMinutes))}</div>
      <p class="banner" id="preview" aria-live="polite"></p>
      ${ro ? null : html`<button class="full">Enregistrer</button>`}
    </form></div>`;

  const serviceForm = (s: SettingsView['services'][number] | null) => html`<form method="post" action="${`${base}/prestations`}" class="svcform stack" id="${`svc-${s?.id ?? 'new'}`}">
      ${s ? html`<input type="hidden" name="id" value="${s.id}">` : html`<input type="hidden" name="actif" value="on">`}
      <label>Nom <span class="count"></span><input type="text" name="nom" maxlength="${SERVICE_NAME_MAX}" value="${s?.name ?? ''}" placeholder="Ex. Coupe + barbe" ${ro ? html`disabled` : null} required></label>
      <div><div class="chips">${[15, 20, 30, 45, 60].map((m) => html`<button type="button" class="chip" data-min="${m}" ${ro ? html`disabled` : null}>${m} min</button>`)}</div>
      <label>Durée (min)<input type="number" inputmode="numeric" name="duree" min="5" max="480" step="5" value="${s?.durationMinutes ?? 30}" ${ro ? html`disabled` : null}></label></div>
      <label>Prix<span class="euro"><input type="text" inputmode="decimal" name="prix" value="${s ? euros(s.priceCents) : ''}" ${ro ? html`disabled` : null} required> €</span></label>
      ${ro ? null : html`<button class="full">${s ? 'Enregistrer' : 'Ajouter'}</button>`}
    </form>`;

  const servicesCard = html`
    ${v.services.length > 0 && v.services.every((s) => !s.active) ? html`<div class="banner warn">Toutes les prestations sont masquées : tes clients ne peuvent plus réserver.</div>` : null}
    ${v.services.map(
      (s) => html`<div class="card svc ${s.active ? '' : 'off'}"><details><summary>${s.name} · ${s.durationMinutes} min · ${euros(s.priceCents)} €</summary>${serviceForm(s)}</details>
        <label class="sw"><input type="checkbox" name="actif" form="${`svc-${s.id}`}" aria-label="${`Proposer ${s.name}`}" ${s.active ? html`checked` : null} ${ro ? html`disabled` : null}></label></div>`,
    )}
    ${ro ? null : html`<details class="card"><summary><b>+ Nouvelle prestation</b></summary>${serviceForm(null)}</details>`}`;

  const supplementForm = (s: SettingsView['supplements'][number] | null) => html`<form method="post" action="${`${base}/supplements`}" class="svcform stack" id="${`sup-${s?.id ?? 'new'}`}">
      ${s ? html`<input type="hidden" name="id" value="${s.id}">` : html`<input type="hidden" name="actif" value="on">`}
      <label>Nom <span class="count"></span><input type="text" name="nom" maxlength="${SERVICE_NAME_MAX}" value="${s?.name ?? ''}" placeholder="Ex. Barbe" ${ro ? html`disabled` : null} required></label>
      <label>Durée en plus (min)<input type="number" inputmode="numeric" name="duree" min="0" max="240" step="5" value="${s?.durationMinutes ?? 10}" ${ro ? html`disabled` : null} required></label>
      <label>Prix en plus<span class="euro"><input type="text" inputmode="decimal" name="prix" value="${s ? euros(s.priceCents) : ''}" ${ro ? html`disabled` : null} required> €</span></label>
      ${ro ? null : html`<button class="full">${s ? 'Enregistrer' : 'Ajouter'}</button>`}
    </form>`;

  const supplementsCard =
    ro && v.supplements.length === 0
      ? null
      : html`<h3>Suppléments</h3><p class="muted">Ils s'ajoutent à une prestation quand tu saisis un RDV toi-même. Tes clients ne les voient pas sur WhatsApp.</p>
    ${v.supplements.map(
      (s) => html`<div class="card svc ${s.active ? '' : 'off'}"><details><summary>${s.name} · +${s.durationMinutes} min · +${euros(s.priceCents)} €</summary>${supplementForm(s)}</details>
        <label class="sw"><input type="checkbox" name="actif" form="${`sup-${s.id}`}" aria-label="${`Proposer ${s.name}`}" ${s.active ? html`checked` : null} ${ro ? html`disabled` : null}></label></div>`,
    )}
    ${ro ? null : html`<details class="card"><summary><b>+ Nouveau supplément</b></summary>${supplementForm(null)}</details>`}`;

  const serviceProposals =
    v.proposals.length === 0
      ? null
      : html`<div class="card"><h2>Durées à revoir</h2><p class="muted">D'après les derniers « Fini ». Rien ne change sans ton accord.</p>
          ${proposalRows(base, v.proposals, { retour: 'reglages' })}</div>`;

  const phoneValue = v.barber.personalPhone ? `+${v.barber.personalPhone}` : '';
  const checkinCard = html`<div class="card"><h2>« T'es à l'heure ? »</h2>
    <p class="muted">Peuks te pose la question sur ton WhatsApp perso, au plus une fois toutes les 2 h, quand tu as un RDV dans l'heure. Tu réponds en un clic : Oui, +10 ou +20.</p>
    <form method="post" action="${`${base}/verif`}" class="stack">
      <label>WhatsApp perso<input type="tel" name="perso" value="${phoneValue}" placeholder="06 12 34 56 78" autocomplete="off"></label>
      <div class="muted">Ce numéro ne sera jamais traité comme un client. Vide = pas de question.</div>
      <label class="sw"><input type="checkbox" name="verif" ${v.barber.delayCheckEnabled ? html`checked` : null}> Me poser la question</label>
      <div class="chips" style="margin:0">${WEEKDAYS.map(
        (label, i) => html`<label><input type="checkbox" name="${`verif${i + 1}`}" aria-label="${label}" ${v.barber.delayCheckDays.includes(i + 1) ? html`checked` : null}><span>${label.slice(0, 3)}</span></label>`,
      )}</div>
      <button class="full">Enregistrer</button>
    </form></div>`;

  const renterCard = v.canEditRenterProfile
    ? html`<div class="card"><h2>Ta fiche (vue par tes clients)</h2>
      <p class="muted">L'adresse et l'accès viennent du salon. Le reste est à toi. Tout est facultatif.</p>
      <form method="post" action="${`${base}/fiche`}" class="stack">
        <label>Moyens de paiement<input type="text" id="paiement" name="paiement" maxlength="120" value="${v.renter.paymentMethods ?? ''}"></label>
        ${payChips()}
        <label>Tarifs affichés<input type="text" name="tarifs" maxlength="300" value="${v.renter.displayedPrices ?? ''}"></label>
        <label>Âge minimum enfant (ans)<input type="number" inputmode="numeric" name="age" min="1" max="17" value="${v.renter.childMinAge ?? ''}"></label>
        <label>Règle en cas de retard<input type="text" name="retard" maxlength="200" value="${v.renter.latePolicy ?? ''}"></label>
        <button class="full">Enregistrer ma fiche</button>
      </form></div>`
    : null;

  const referralCard = v.canEditRenterReferral
    ? html`<div class="card"><h2>Report vers un collègue</h2>
      <p class="muted">Quand tu es complet, Peuks peut proposer un collègue du salon à tes clients. Et l'inverse. Toi seul règles ça.</p>
      <form method="post" action="${`${base}/report`}" class="stack">
        <label class="sw"><input type="checkbox" name="envoyer" ${v.barber.colleagueReferralEnabled ? html`checked` : null}> Envoyer mes clients quand je suis complet</label>
        <label class="sw"><input type="checkbox" name="recevoir" ${v.barber.colleagueReceiveEnabled ? html`checked` : null}> Recevoir les clients d'un collègue</label>
        <button class="full">Enregistrer</button>
      </form></div>`
    : null;

  const sections: [string, string][] = [['horaires', 'Horaires'], ['prestations', 'Prestations'], ['rdv', 'RDV'], ['retards', 'Retards']];
  if (v.account) sections.push(['compte', 'Compte']);
  return screen(v.shell, {
    active: v.own ? 'reglages' : 'equipe',
    title: v.own ? 'Réglages' : `Réglages de ${v.barber.firstName}`,
    left: v.own ? null : back(base, 'Planning', 'Retour au planning'),
    body: html`${v.own ? null : html`<h3>Réglages de ${v.barber.firstName}</h3>`}
      ${tabs('reglages', sections)}
      ${ro ? html`<div class="banner muted">Tes horaires, prestations et prix sont réglés par le gérant du salon.</div>` : null}
      ${flashBox(v.flash)}
      <div data-panel="horaires">${hoursCard}</div>
      <div data-panel="prestations" hidden>${serviceProposals}${servicesCard}${supplementsCard}</div>
      <div data-panel="rdv" hidden>${bookingCard}${referralCard}${renterCard}</div>
      <div data-panel="retards" hidden>${checkinCard}</div>
      ${v.account ? html`<div data-panel="compte" hidden>${accountCards(v.account)}</div>` : null}`,
  });
}

const payChips = () =>
  html`<div class="chips" style="margin:0">${['CB', 'Espèces', 'Apple Pay', 'Wero'].map((p) => html`<button type="button" class="chip" data-pay="${p}">${p}</button>`)}</div>`;

// ---------------------------------------------------------------------------
// « Compte » : ce que chacun règle pour lui (dans Réglages)
// ---------------------------------------------------------------------------

export interface AccountView {
  /** Gérant seulement : « Je coupe aussi ». `linked` : il a déjà une fiche de barber. */
  cutting: { cuts: boolean; linked: boolean; firstName: string | null } | null;
}

export function accountCards(v: AccountView): Raw {
  const c = v.cutting;
  const cutting = !c
    ? null
    : html`<div class="card"><h2>Je coupe aussi : ${c.cuts ? 'oui' : 'non'}</h2>
        ${
          c.cuts
            ? html`<p class="muted">Tes clients peuvent réserver avec toi. Si tu désactives, « Mon planning » disparaît et tu n'es plus proposé aux clients. Ton historique est gardé.</p>
              <div class="stack full">${postButton('/ecran/coupe', 'Je ne coupe plus', {}, 'outline-red', 'Ne plus couper ? Tu ne seras plus proposé aux clients.')}</div>`
            : html`<p class="muted">Tu n'es pas proposé aux clients et tu n'as pas de planning à toi.</p>
              <form method="post" action="/ecran/coupe" class="stack">
                <input type="hidden" name="actif" value="on">
                ${c.linked ? null : html`<label>Ton prénom (vu par tes clients)<input type="text" name="prenom" maxlength="20" value="${c.firstName ?? ''}" required></label>
                  <div class="muted">Ta nouvelle fiche sera vide : ajoute ensuite tes horaires et tes prestations. Si tu avais déjà une fiche de barber, demande à Peuks de la relier.</div>`}
                <button class="full">Je coupe aussi</button>
              </form>`
        }</div>`;
  return html`${cutting}
    <div class="card"><h2>Ton accès à l'app</h2>
      <p class="muted what">Nouveau téléphone ou lien perdu. L'ancien ne marchera plus.</p>
      <div class="stack full">${postButton('/ecran/mon-lien', 'Envoyer un nouveau lien', {}, 'accent', 'Créer un nouveau lien ? L’ancien ne marchera plus.')}
      ${postButton('/ecran/deconnexion', 'Se déconnecter', {}, 'outline-red', 'Te déconnecter de cet écran ?')}</div></div>`;
}

/** Réglages d'un gérant qui n'a pas de planning à lui. */
export function accountPage(v: { shell: Shell; account: AccountView; flash: Flash | null }): string {
  return screen(v.shell, { active: 'reglages', title: 'Réglages', body: html`${flashBox(v.flash)}${accountCards(v.account)}` });
}

// ---------------------------------------------------------------------------
// Équipe (gérant)
// ---------------------------------------------------------------------------

export interface TeamView {
  shell: Shell;
  /** Salariés et apprentis, sans la fiche du gérant. */
  team: {
    id: string;
    firstName: string;
    status: 'salarie' | 'apprenti';
    occupancyPercent: number | null;
    link: { active: boolean; lastUsedAt: Date | null };
  }[];
  /** Loueurs : prénom et occupation, RIEN d'autre (§5). */
  chairs: { firstName: string; occupancyPercent: number | null }[];
  /** Anciens de l'équipe (salariés, apprentis). */
  gone: { id: string; firstName: string }[];
  /** Report entre barbers du salon ; null : il ne concernerait personne. */
  referral: boolean | null;
  flash: Flash | null;
}

const lastUse = (d: Date | null) => (d ? `utilisé ${jourLong(parisDateOf(d))} à ${heure(d)}` : 'jamais ouvert');
const parisDateOf = (d: Date) => {
  const p = parisParts(d);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
};
const meter = (p: number | null) => html`<div class="meter"><i style="width:${p ?? 0}%"></i></div>`;
const percent = (p: number | null) => (p === null ? 'pas d’horaires' : `${p} %`);

export function teamPage(v: TeamView): string {
  const action = (label: string, explain: string, path: string, fields: Record<string, string>, cls: string, confirm: string) =>
    html`<div class="stack full"><p class="muted" style="margin:0">${explain}</p>${postButton(path, label, fields, cls, confirm)}</div>`;

  const member = (b: TeamView['team'][number]) => html`<div class="card"><div class="row"><span class="name grow">${b.firstName}</span><span class="badge">${b.status === 'apprenti' ? 'apprenti' : 'salarié'}</span></div>
      <div class="muted" style="margin-top:8px">Occupation sur 7 jours : ${percent(b.occupancyPercent)}</div>${meter(b.occupancyPercent)}
      <div class="actions"><a class="btn light" href="${`/ecran/barber/${b.id}`}">Planning</a><a class="btn light" href="${`/ecran/barber/${b.id}/reglages`}">Horaires et prix</a></div>
      <details><summary class="muted">Accès de ${b.firstName} à l'app</summary>
        <p class="muted">${b.link.active ? `Lien ${lastUse(b.link.lastUsedAt)}` : 'Aucun accès pour le moment.'}</p>
        <div class="stack">
          ${action(
            'Envoyer un nouveau lien',
            'Nouveau téléphone ou lien perdu. L’ancien ne marchera plus.',
            '/ecran/salon/liens',
            { barber: b.id, action: 'nouveau' },
            'accent',
            b.link.active ? `Envoyer un nouveau lien à ${b.firstName} ? L’ancien ne marchera plus.` : `Créer un lien pour ${b.firstName} ?`,
          )}
          ${
            b.link.active
              ? action(
                  'Retirer son accès',
                  'S’il a perdu son téléphone. Les clients peuvent toujours réserver avec lui.',
                  '/ecran/salon/liens',
                  { barber: b.id, action: 'couper' },
                  'outline-red',
                  `Retirer l’accès de ${b.firstName} à l’app ? Les clients peuvent toujours réserver avec lui.`,
                )
              : null
          }
        </div></details>
      <details><summary class="muted">Départ du salon</summary>
        ${action(
          'Il ne travaille plus ici',
          'Il n’est plus proposé aux clients et son accès est coupé. Son historique est gardé. Tu pourras le faire revenir.',
          '/ecran/salon/depart',
          { barber: b.id, action: 'parti' },
          'outline-red',
          `${b.firstName} ne travaille plus ici ?`,
        )}</details></div>`;

  const referral =
    v.referral === null
      ? null
      : html`<div class="card"><h2>Report vers un collègue</h2>
        <p class="muted">Quand un barber est complet, Peuks propose à son client un collègue qui a de la place. Vaut pour tes salariés, tes apprentis et toi ; un loueur règle le sien lui-même.</p>
        <form method="post" action="/ecran/salon/report" class="stack">
          <label class="sw"><input type="checkbox" name="report" ${v.referral ? html`checked` : null}> Activer le report entre barbers</label>
          <button class="full">Enregistrer</button>
        </form></div>`;

  const gone =
    v.gone.length === 0
      ? null
      : html`<details class="card"><summary class="muted">Anciens de l'équipe (${v.gone.length})</summary>
        ${v.gone.map(
          (b) => html`<div class="item row"><span class="grow">${b.firstName}</span>${postButton(
            '/ecran/salon/depart',
            'Il revient',
            { barber: b.id, action: 'revient' },
            'light',
            `${b.firstName} revient ? Il sera de nouveau proposé aux clients.`,
          )}</div>`,
        )}</details>`;

  const teamBlock = v.team.length === 0 ? null : html`<h3>Ton équipe</h3>${v.team.map(member)}`;
  const chairBlock =
    v.chairs.length === 0
      ? null
      : html`<h3>Fauteuils loués</h3>${v.chairs.map(
          (c) => html`<div class="card"><div class="row"><span class="name grow">${c.firstName}</span><span class="pct">${percent(c.occupancyPercent)}</span></div>${meter(c.occupancyPercent)}</div>`,
        )}`;
  const empty = v.team.length === 0 && v.chairs.length === 0 ? html`<div class="card muted" style="text-align:center">Personne d'autre dans le salon pour le moment.</div>` : null;

  return screen(v.shell, { active: 'equipe', title: 'Équipe', body: html`${flashBox(v.flash)}${teamBlock}${referral}${chairBlock}${empty}${gone}` });
}

// ---------------------------------------------------------------------------
// Salon (gérant)
// ---------------------------------------------------------------------------

export interface SalonView {
  shell: Shell;
  salon: {
    address: string | null;
    accessInfo: string | null;
    paymentMethods: string | null;
    displayedPrices: string | null;
    childMinAge: number | null;
    latePolicy: string | null;
    googleReviewUrl: string | null;
    reviewPsEnabled: boolean;
  };
  flash: Flash | null;
}

export function salonPage(v: SalonView): string {
  const s = v.salon;
  const field = (label: string, name: string, max: number, value: string | null) =>
    html`<label>${label}<input type="text" name="${name}" ${name === 'paiement' ? html`id="paiement"` : null} maxlength="${max}" value="${value ?? ''}"></label>`;
  const fiche = html`<div class="card"><h2>Fiche du salon</h2>
    <p class="muted">Ce que voient les clients dans « Infos du salon ». Tout est facultatif.</p>
    <form method="post" action="/ecran/salon/fiche" class="stack">
      ${field('Adresse', 'adresse', 150, s.address)}
      ${field('Accès (métro, étage, code)', 'acces', 120, s.accessInfo)}
      ${field('Moyens de paiement', 'paiement', 120, s.paymentMethods)}
      ${payChips()}
      ${field('Tarifs affichés', 'tarifs', 300, s.displayedPrices)}
      <label>Âge minimum enfant (ans)<input type="number" inputmode="numeric" name="age" min="1" max="17" value="${s.childMinAge ?? ''}"></label>
      ${field('Règle en cas de retard', 'retard', 200, s.latePolicy)}
      <label>Lien d'avis Google<input type="url" name="avis" maxlength="300" value="${s.googleReviewUrl ?? ''}" placeholder="https://…"></label>
      <label class="sw"><input type="checkbox" name="ps_avis" ${s.reviewPsEnabled ? html`checked` : null}> Ajouter « Un avis Google aide beaucoup le salon » en bas de « C'est calé »</label>
      <button class="full">Enregistrer la fiche</button>
    </form></div>`;
  return screen(v.shell, { active: 'salon', title: 'Salon', body: html`${flashBox(v.flash)}${fiche}` });
}

// ---------------------------------------------------------------------------
// Bilan (gérant et loueur)
// ---------------------------------------------------------------------------

export interface BilanWeek {
  label: string;
  /** « 13 au 20 déc. » */
  periode: string;
  /** Total des salariés et apprentis ; null : pas d'équipe. */
  team: Figures | null;
  /** La ligne du gérant qui coupe, sous le total de son équipe. */
  me: { rdv: number; lapins: number } | null;
  /** Chiffres de la personne elle-même (loueur, ou gérant qui est toute son équipe). */
  own: Figures | null;
  /** Loueurs vus par le gérant : l'occupation, RIEN d'autre (§5). */
  chairs: { firstName: string; occupancyPercent: number | null }[];
}

export interface BilanView {
  shell: Shell;
  weeks: BilanWeek[];
  /** Gérant : réglages du message du dimanche. */
  settings: { managerPhone: string | null; summaryTime: string } | null;
  flash: Flash | null;
}

const figureList = (f: Figures) => html`<dl class="figures">
  <dt>RDV pris par Peuks</dt><dd>${f.rdv}</dd>
  <dt>Annulations à l'avance</dt><dd>${f.annulations}</dd>
  <dt>Places re-remplies</dt><dd>${bilanFr.places(f.places, f.placesCents)}</dd>
  <dt>Envoyés chez un collègue</dt><dd>${f.collegue}</dd>
  <dt>Prévenus d'un retard</dt><dd>${f.retards}</dd>
  <dt>Lapins signalés</dt><dd>${f.lapins}</dd></dl>`;

export function bilanPage(v: BilanView): string {
  const week = (w: BilanWeek) => html`<h3>${w.label} · ${w.periode}</h3>
    ${w.own ? html`<div class="card"><h2>Tes chiffres</h2>${figureList(w.own)}</div>` : null}
    ${
      w.team
        ? html`<div class="card"><h2>Ton équipe</h2>${figureList(w.team)}
            ${w.me ? html`<p style="margin:12px 0 0"><b>Toi : ${bilanFr.toi(w.me.rdv, w.me.lapins)}</b></p>` : null}</div>`
        : null
    }
    ${
      w.chairs.length
        ? html`<div class="card"><h2>Fauteuils loués</h2>${w.chairs.map(
            (c) => html`<div class="row"><span class="grow">${c.firstName}</span><b>${percent(c.occupancyPercent)}</b></div>${meter(c.occupancyPercent)}`,
          )}</div>`
        : null
    }
    ${!w.own && !w.team && !w.chairs.length ? html`<div class="card muted" style="text-align:center">Rien à compter pour le moment.</div>` : null}`;

  const s = v.settings;
  const settings = !s
    ? null
    : html`<div class="card" style="margin-top:24px"><h2>Bilan du dimanche</h2>
      <p class="muted">Ces chiffres (du dimanche 20h au dimanche 20h) sur ton WhatsApp perso. Chaque barber reçoit les siens sur le numéro perso de ses réglages. D'un loueur, tu ne reçois que l'occupation de son fauteuil.</p>
      <form method="post" action="/ecran/salon/bilan" class="stack">
        <label>Ton WhatsApp perso<input type="tel" name="gerant" value="${s.managerPhone ? `+${s.managerPhone}` : ''}" placeholder="06 12 34 56 78" autocomplete="off"></label>
        <div class="muted">Ce numéro ne sera jamais traité comme un client. Vide = pas de bilan pour toi.</div>
        <label>Envoyé le dimanche à<input type="time" name="heure" min="20:00" max="23:30" value="${s.summaryTime.slice(0, 5)}" required></label>
        <button class="full">Enregistrer</button>
      </form></div>`;

  return screen(v.shell, { active: 'bilan', title: 'Bilan', body: html`${flashBox(v.flash)}${v.weeks.map(week)}${settings}` });
}

// ---------------------------------------------------------------------------
// Refus (RDV à venir) et nouveau lien
// ---------------------------------------------------------------------------

/** « Impossible : il reste des RDV à venir », avec la liste. */
export function blockedPage(v: { shell: Shell; active: TabId; title: string; barberId: string; upcoming: UpcomingForBarber[]; backHref: string }): string {
  const n = v.upcoming.length;
  return screen(v.shell, {
    active: v.active,
    title: v.title,
    body: html`<div class="card warn"><h2>${v.title}</h2>
      <p>Impossible : il reste ${n > 1 ? `${n} RDV à venir` : '1 RDV à venir'}. Attends qu'ils soient passés, ou annule-les d'abord (« Imprévu » sur le planning).</p>
      ${v.upcoming.map(
        (a) => html`<div class="item"><a href="${`/ecran/barber/${v.barberId}?jour=${parisDateOf(a.startsAt)}`}" style="color:inherit"><b>${a.clientFirstName ?? 'Client'}</b> · ${jourLong(parisDateOf(a.startsAt))} à ${heure(a.startsAt)}${a.serviceName ? ` · ${a.serviceName}` : ''}</a></div>`,
      )}</div>
      <a class="btn light full" href="${v.backHref}">Retour</a>`,
  });
}

/** Le lien n'est montré qu'une fois, juste après sa création. */
export function newLinkPage(opts: { shell: Shell; active: TabId; who: string; url: string; personalPhone: string | null; backHref: string }): string {
  const text = `Ton lien Peuks, garde-le pour toi : ${opts.url}`;
  const share = opts.personalPhone
    ? `https://wa.me/${opts.personalPhone}?text=${encodeURIComponent(text)}`
    : `https://wa.me/?text=${encodeURIComponent(text)}`;
  return screen(opts.shell, {
    active: opts.active,
    title: 'Nouveau lien',
    left: back(opts.backHref, 'Retour'),
    body: html`<div class="card stack"><h2>Nouveau lien pour ${opts.who}</h2><div>L'ancien lien ne marche plus. <b>Ce lien ne sera plus affiché</b> : envoie-le maintenant.</div>
      <input type="text" id="lien" readonly value="${opts.url}">
      <button type="button" class="light" onclick="navigator.clipboard.writeText(document.getElementById('lien').value);this.textContent='Copié'">Copier</button>
      <a class="btn green" target="_blank" rel="noopener" href="${share}">Envoyer par WhatsApp</a></div>
    <a class="btn light full" href="${opts.backHref}">Retour</a>`,
  });
}
