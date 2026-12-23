/**
 * Pages de l'écran barber (HTML pour mobile, généré par le serveur, sans framework).
 * Textes de l'écran = pour le barber et le gérant. Les textes envoyés aux CLIENTS (messages
 * pré-remplis des liens wa.me) restent dans src/messages/fr.ts.
 */
import type { PlanningAppt, PlanningBlock } from '../agenda/day.js';
import { minutesLabel, type PendingLate } from '../delays/client-late.js';
import type { Shift } from '../agenda/delays.js';
import { formatRanges, SERVICE_NAME_MAX, SLOT_STEPS } from '../agenda/settings.js';
import { addDays, parisParts } from '../agenda/time.js';
import type { WaitlistLine } from '../waitlist/entries.js';
import { fr, heure, jourLong, majuscule, prix } from '../messages/fr.js';
import { html, page, postButton } from './html.js';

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
  lien_coupe: 'Lien coupé : il ne marche plus.',
};

const flashBox = (f: Flash | null) =>
  !f ? null : f.kind === 'ok' ? html`<div class="toast" role="status">✓ Enregistré</div>` : html`<div class="banner err" role="alert">${f.text}</div>`;

const pill = (href: string, label: string, aria = label) => html`<a class="hbtn" href="${href}" aria-label="${aria}">${label}</a>`;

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

export const errorPage = (title: string, text: string) => page(title, html`<div class="card">${text}</div>`);

// ---------------------------------------------------------------------------
// Planning du jour
// ---------------------------------------------------------------------------

export interface PlanningView {
  barber: { id: string; firstName: string };
  day: string;
  isToday: boolean;
  prevDay: string;
  nextDay: string;
  /** Le gérant regarde le planning d'un salarié : lien retour vers le salon. */
  viewerIsManager: boolean;
  hours: { startTime: string; endTime: string }[];
  delay: { currentMinutes: number; declaredMinutes: number } | null;
  appts: { appt: PlanningAppt; shift: Shift | null; canMark: boolean; canLapin: boolean }[];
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

  return html`<div class="datebar"><a class="btn light" href="${href(addDays(monday, -7))}" aria-label="Semaine précédente">◂</a>
    <div class="mid"><b class="ub">Semaine du ${shortDay(monday)}</b></div>
    <a class="btn light" href="${href(addDays(monday, 7))}" aria-label="Semaine suivante">▸</a></div>
    ${w.days.some((d) => d.day === w.today) ? null : html`<p><a class="btn light full" href="${base}">Cette semaine</a></p>`}
    <div class="week"><div class="wgrid"><div class="wh wc"></div>
      ${w.days.map(
        (d, i) => html`<a class="wh ${d.day === w.today ? 'today' : ''}" href="${href(d.day)}" data-goto="jour">${WEEKDAYS[i]!.slice(0, 3)}<span>${shortDay(d.day)}</span></a>`,
      )}
      <div class="wt" style="${height}">${hourMarks.map((m) => html`<span style="top:${(m - min) * PX}px">${clockLabel(m)}</span>`)}</div>
      ${w.days.map(
        (d) => html`<div class="wd ${d.day === w.today ? 'today' : ''}" style="${height}">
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
    </div></div>`;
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
    status === 'confirme' ? ['ok', '✔ confirmé']
    : status === 'non_confirme' ? ['warn', '● non confirmé']
    : status === 'honore' ? ['ok', 'venu ✓']
    : status === 'lapin' ? ['bad', 'lapin']
    : status === 'annule' ? ['bad', 'annulé']
    : ['', 'en attente'];
  return html`<span class="badge ${cls!}">${label!}</span>`;
}

export function planningPage(v: PlanningView): string {
  const base = `/ecran/barber/${v.barber.id}`;
  const q = (extra: Record<string, string> = {}) => ({ jour: v.day, ...extra });
  const name = (a: PlanningAppt) => a.clientFirstName ?? 'Client';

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

  const noticeCard =
    v.autoAlerts
      ? v.delayNotices.length > 0
        ? html`<div class="card"><h2>Peuks prévient tes clients</h2>
          <p class="muted">Le message part dans 2 minutes environ. Tu peux encore changer le retard d'ici là.</p>
          ${v.delayNotices.map(({ appt, shift }) => html`<div class="item"><p><b>${name(appt)}</b> · ${heure(appt.startsAt)} → <span class="late">${heure(shift.newStartsAt)}</span></p></div>`)}</div>`
        : null
      : v.delayNotices.length + v.earlier.length > 0
      ? html`<div class="card warn"><h2>À prévenir (retard de plus de 10 min)</h2>
        <p class="muted">Peuks n'a pas prévenu ces clients : ouvre WhatsApp (le message est prêt), envoie, puis coche « Prévenu ».</p>
        ${v.delayNotices.map(
          ({ appt, shift }) => html`<div class="item"><p><b>${name(appt)}</b> · ${heure(appt.startsAt)} → <span class="late">${heure(shift.newStartsAt)}</span></p>
            <div class="row">${waLink(appt.clientWaId, fr.barberEcrit.retard(appt.clientFirstName, appt.startsAt, shift.newStartsAt))}
            ${postButton(`${base}/retard/prevenu`, '✓ Prévenu', q({ rdv: appt.id }), 'light')}</div></div>`,
        )}
        ${v.earlier.map(
          ({ appt, at }) => html`<div class="item"><p><b>${name(appt)}</b> peut venir à ${heure(at)} <span class="muted">(prévenu +${appt.notifiedShiftMinutes} min, pas d'obligation)</span></p>
            <div class="row">${waLink(appt.clientWaId, fr.barberEcrit.plusTot(appt.clientFirstName, at))}</div></div>`,
        )}</div>`
      : null;

  const imprevuList = v.imprevu.map(
    (a) => html`<div class="item"><p><b>${name(a)}</b> · ${heure(a.startsAt)}${a.serviceName ? ` · ${a.serviceName}` : ''}</p>
      ${
        a.imprevuNotifiedAt
          ? html`<div class="muted">✓ prévenu, RDV annulé</div>`
          : v.imprevuSending.has(a.id)
            ? html`<div class="muted">RDV annulé. Peuks est en train de le prévenir…</div>`
            : html`<div class="row">${waLink(a.clientWaId, fr.barberEcrit.imprevu(a.clientFirstName, a.startsAt, v.isToday))}
              ${postButton(`${base}/imprevu/prevenu`, a.imprevuAt ? '✓ Prévenu' : '✓ Prévenu (annule le RDV)', q({ rdv: a.id }), a.imprevuAt ? 'light' : 'red')}</div>`
      }</div>`,
  );
  const imprevuCard =
    v.imprevu.length === 0
      ? null
      : v.imprevu.some((a) => !a.imprevuNotifiedAt)
        ? html`<div class="card warn"><h2>Imprévu : clients à prévenir</h2>
          ${v.imprevu.some((a) => !a.imprevuNotifiedAt && !v.imprevuSending.has(a.id))
            ? html`<p class="muted">Peuks n'a pas pu prévenir certains clients : ouvre WhatsApp (le message est prêt), envoie, puis coche « Prévenu ».</p>`
            : null}${imprevuList}</div>`
        : html`<details class="card"><summary class="muted">✓ Imprévu : ${v.imprevu.length} client(s) prévenu(s)</summary>${imprevuList}</details>`;

  const apptCard = ({ appt, shift, canMark, canLapin }: PlanningView['appts'][number]) => html`<div class="card"><div class="rdv">
      <div class="when">${
        shift && shift.shiftMinutes > 0 ? html`<s>${heure(appt.startsAt)}</s><small>${heure(shift.newStartsAt)}</small>` : heure(appt.startsAt)
      }</div>
      <div class="grow"><b>${name(appt)}</b><div class="muted">${appt.serviceName ? `${appt.serviceName} · ` : ''}${prix(appt.priceCents)}${appt.referredFromName ? ` · ${fr.report.reporteDepuis(appt.referredFromName)}` : ''}</div>${statusPill(appt.status)}</div></div>
      ${
        canMark
          ? html`<div class="row" style="margin-top:12px">
            ${postButton(`${base}/presence`, 'Venu', q({ rdv: appt.id, resultat: 'honore' }), appt.status === 'honore' ? 'green' : 'light')}
            ${canLapin ? postButton(`${base}/presence`, 'Lapin', q({ rdv: appt.id, resultat: 'lapin' }), appt.status === 'lapin' ? 'red' : 'light') : null}</div>`
          : null
      }</div>`;

  const timeline = [
    ...v.appts.map((x) => ({ at: minutesIn(x.appt.startsAt, v.day), node: apptCard(x) })),
    ...freeGaps(v).map((g) => ({ at: g.from, node: html`<div class="gap">Libre ${clockLabel(g.from)} – ${clockLabel(g.to)}</div>` })),
  ].sort((a, b) => a.at - b.at);

  const apptList =
    v.appts.length === 0
      ? html`<div class="card muted" style="text-align:center">✂️ Aucun RDV ce jour-là.</div>`
      : timeline.map((t) => t.node);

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
    (b) => html`<div class="banner row"><div class="grow">⛔ ${BLOCK_LABEL[b.kind]} · ${b.kind === 'jour_off' ? 'toute la journée' : `${heure(b.startsAt)} – ${heure(b.endsAt)}`}${b.reason ? html` <span class="muted">(${b.reason})</span>` : null}</div>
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

  const dayPanel = html`<div class="datebar"><a class="btn light" href="${`${base}?jour=${v.prevDay}`}" aria-label="Jour précédent">◂</a>
      <div class="mid"><b class="ub">${majuscule(jourLong(v.day))}</b><span class="badge">${v.hours.length ? formatRanges(v.hours) : 'Pas d’horaires ce jour-là'}</span></div>
      <a class="btn light" href="${`${base}?jour=${v.nextDay}`}" aria-label="Jour suivant">▸</a></div>
    ${v.isToday ? null : html`<p><a class="btn light full" href="${base}">Aujourd'hui</a></p>`}
    ${clientLateCards}${delayCard}${noticeCard}${imprevuCard}${blocksBanner}${apptList}${waitlistCard}${panels}`;

  return page(
    `${v.barber.firstName} · planning`,
    html`${tabs('planning', [['jour', 'Jour'], ['semaine', 'Semaine']], v.flash ? 'jour' : undefined)}
    ${flashBox(v.flash)}
    <div data-panel="jour">${dayPanel}</div>
    <div data-panel="semaine" hidden>${weekPanel(base, v.week)}</div>
    ${v.viewerIsManager ? null : html`<div class="full" style="margin-top:24px">${postButton('/ecran/deconnexion', 'Se déconnecter', {}, 'outline-red', 'Te déconnecter de cet écran ?')}</div>`}`,
    {
      title: `Peuks · ${v.barber.firstName}`,
      left: v.viewerIsManager ? pill('/ecran', '‹ Salon', 'Retour au salon') : null,
      right: pill(`${base}/reglages`, '⚙ Réglages', 'Réglages'),
    },
  );
}

/** « Ces RDV vont être annulés » : dernière étape avant d'envoyer les messages d'imprévu. */
export function imprevuConfirmPage(v: {
  barberId: string;
  form: Record<string, string | undefined>;
  wholeDay: boolean;
  start: Date;
  end: Date;
  affected: { startsAt: Date; clientFirstName: string | null; serviceName: string | null }[];
}): string {
  const base = `/ecran/barber/${v.barberId}`;
  const day = v.form.jour ?? '';
  const n = v.affected.length;
  const fields: Record<string, string> = { jour: day, confirme: '1' };
  for (const k of ['debut', 'fin', 'journee', 'raison'] as const) {
    const value = v.form[k];
    if (value) fields[k] = value;
  }
  return page(
    'Imprévu',
    html`<div class="card warn"><h2>${n > 1 ? `${n} RDV vont être annulés` : '1 RDV va être annulé'}</h2>
      <p class="muted">${majuscule(jourLong(day))}, ${v.wholeDay ? 'toute la journée' : `${heure(v.start)} – ${heure(v.end)}`}. Peuks écrit à chaque client tout de suite, pour lui proposer un autre créneau.</p>
      ${v.affected.map((a) => html`<div class="item"><p><b>${a.clientFirstName ?? 'Client'}</b> · ${heure(a.startsAt)}${a.serviceName ? ` · ${a.serviceName}` : ''}</p></div>`)}
      </div>
      <div class="stack">
        ${postButton(`${base}/imprevu`, 'Annuler ces RDV et prévenir', fields, 'red full')}
        <a class="btn light full" href="${`${base}?jour=${day}`}">Ne rien faire</a>
      </div>`,
    { title: 'Imprévu' },
  );
}

export const timeInput = hhmm;

// ---------------------------------------------------------------------------
// Réglages d'un barber
// ---------------------------------------------------------------------------

const WEEKDAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const NOTICE_CHOICES = [0, 30, 60, 120, 180, 1440];

export interface SettingsView {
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
  viewerIsManager: boolean;
  hours: { weekday: number; startTime: string; endTime: string }[];
  /** Saisie refusée à réafficher telle quelle (horaires). */
  hoursInput?: Record<number, string>;
  services: { id: string; name: string; durationMinutes: number; priceCents: number; active: boolean }[];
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
    ${v.services.length > 0 && v.services.every((s) => !s.active) ? html`<div class="banner warn">⚠️ Toutes les prestations sont masquées : tes clients ne peuvent plus réserver.</div>` : null}
    ${v.services.map(
      (s) => html`<div class="card svc ${s.active ? '' : 'off'}"><details><summary>${s.name} · ${s.durationMinutes} min · ${euros(s.priceCents)} €</summary>${serviceForm(s)}</details>
        <label class="sw"><input type="checkbox" name="actif" form="${`svc-${s.id}`}" aria-label="${`Proposer ${s.name}`}" ${s.active ? html`checked` : null} ${ro ? html`disabled` : null}></label></div>`,
    )}
    ${ro ? null : html`<details class="card"><summary><b>+ Nouvelle prestation</b></summary>${serviceForm(null)}</details>`}`;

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

  return page(
    `${v.barber.firstName} · réglages`,
    html`${tabs('reglages', [['horaires', 'Horaires'], ['prestations', 'Prestations'], ['rdv', 'RDV'], ['retards', 'Retards']])}
      ${ro ? html`<div class="banner muted">Tes horaires, prestations et prix sont réglés par le gérant du salon.</div>` : null}
      ${flashBox(v.flash)}
      <div data-panel="horaires">${hoursCard}</div>
      <div data-panel="prestations" hidden>${servicesCard}</div>
      <div data-panel="rdv" hidden>${bookingCard}${referralCard}${renterCard}</div>
      <div data-panel="retards" hidden>${checkinCard}</div>`,
    {
      title: `Réglages · ${v.barber.firstName}`,
      left: html`<a class="hbtn" data-back href="${base}" aria-label="Retour au planning">‹ Planning</a>`,
      right: v.viewerIsManager ? html`<a class="hbtn" data-alt href="/ecran">Salon</a>` : null,
    },
  );
}

const payChips = () =>
  html`<div class="chips" style="margin:0">${['CB', 'Espèces', 'Apple Pay', 'Wero'].map((p) => html`<button type="button" class="chip" data-pay="${p}">${p}</button>`)}</div>`;

// ---------------------------------------------------------------------------
// Écran du gérant
// ---------------------------------------------------------------------------

export interface SalonView {
  salon: {
    name: string;
    address: string | null;
    accessInfo: string | null;
    paymentMethods: string | null;
    displayedPrices: string | null;
    childMinAge: number | null;
    latePolicy: string | null;
    googleReviewUrl: string | null;
    reviewPsEnabled: boolean;
    colleagueReferralEnabled: boolean;
    summaryTime: string;
    managerPhone: string | null;
  };
  team: {
    id: string;
    firstName: string;
    status: 'salarie' | 'apprenti' | 'loueur';
    occupancyPercent: number | null;
    link: { active: boolean; lastUsedAt: Date | null } | null;
  }[];
  flash: Flash | null;
}

const lastUse = (d: Date | null) => (d ? `utilisé ${jourLong(parisDateOf(d))} à ${heure(d)}` : 'jamais ouvert');
const parisDateOf = (d: Date) => {
  const p = parisParts(d);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
};

export function salonPage(v: SalonView): string {
  const s = v.salon;
  const occ = (p: number | null) => (p === null ? 'pas d’horaires' : `${p} % sur 7 jours`);
  const meter = (p: number | null) => html`<div class="meter"><i style="width:${p ?? 0}%"></i></div>`;

  const team = v.team.map((b) =>
    b.status === 'loueur'
      ? html`<div class="card"><div class="row"><span class="name grow">${b.firstName}</span><span class="badge">loueur</span></div>
          <p class="muted" style="margin:8px 0 0">Fauteuil occupé : ${occ(b.occupancyPercent)}. Son agenda, ses horaires et ses prix sont à lui.</p>${meter(b.occupancyPercent)}</div>`
      : html`<div class="card"><div class="row"><span class="name grow">${b.firstName}</span><span class="badge ${b.link?.active ? 'ok' : ''}">${b.link?.active ? 'lien actif' : 'aucun lien'}</span></div>
          <div class="muted" style="margin-top:8px">Occupation : ${occ(b.occupancyPercent)}</div>${meter(b.occupancyPercent)}
          <div class="actions"><a class="btn light" href="${`/ecran/barber/${b.id}`}">Planning</a><a class="btn light" href="${`/ecran/barber/${b.id}/reglages`}">Réglages</a></div>
          <details><summary class="muted">${b.link?.active ? 'Gérer son lien' : 'Créer son lien'}</summary>
            <p class="muted">${b.link?.active ? `Lien ${lastUse(b.link.lastUsedAt)}` : 'Aucun lien actif.'}</p>
            <div class="stack full">
              ${b.link?.active ? postButton('/ecran/salon/liens', 'Couper son lien', { barber: b.id, action: 'couper' }, 'outline-red', `Couper le lien de ${b.firstName} ?`) : null}
              ${postButton(
                '/ecran/salon/liens',
                b.link?.active ? 'Nouveau lien (coupe l’ancien)' : 'Créer son lien',
                { barber: b.id, action: 'nouveau' },
                'accent',
                b.link?.active ? `Remplacer le lien de ${b.firstName} ? L’ancien ne marchera plus.` : `Créer un lien pour ${b.firstName} ?`,
              )}
            </div></details></div>`,
  );

  const field = (label: string, name: string, max: number, value: string | null) =>
    html`<label>${label}<input type="text" name="${name}" ${name === 'paiement' ? html`id="paiement"` : null} maxlength="${max}" value="${value ?? ''}"></label>`;
  const fiche = html`<div class="card"><h2>Fiche du salon</h2>
    <p class="muted">Ce que voient les clients dans « ℹ️ Infos du salon ». Tout est facultatif.</p>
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

  const summary = html`<div class="card"><h2>Bilan du dimanche</h2>
    <p class="muted">Les chiffres de ta semaine (du dimanche 20h au dimanche 20h), sur ton WhatsApp perso. Chaque barber reçoit les siens sur le numéro perso de ses réglages. D'un loueur, tu ne reçois que l'occupation de son fauteuil.</p>
    <form method="post" action="/ecran/salon/bilan" class="stack">
      <label>Ton WhatsApp perso<input type="tel" name="gerant" value="${s.managerPhone ? `+${s.managerPhone}` : ''}" placeholder="06 12 34 56 78" autocomplete="off"></label>
      <div class="muted">Ce numéro ne sera jamais traité comme un client. Si tu coupes aussi, mets le même que dans tes réglages de barber : tu recevras un seul bilan. Vide = pas de bilan pour toi.</div>
      <label>Envoyé le dimanche à<input type="time" name="heure" min="20:00" max="23:30" value="${s.summaryTime.slice(0, 5)}" required></label>
      <button class="full">Enregistrer</button>
    </form></div>`;

  const referral = html`<div class="card"><h2>Report vers un collègue</h2>
    <p class="muted">Quand un barber est complet, Peuks propose à son client un collègue qui a de la place. Vaut pour tes salariés et apprentis ; un loueur règle le sien lui-même.</p>
    <form method="post" action="/ecran/salon/report" class="stack">
      <label class="sw"><input type="checkbox" name="report" ${s.colleagueReferralEnabled ? html`checked` : null}> Activer le report entre barbers</label>
      <button class="full">Enregistrer</button>
    </form></div>`;

  const me = html`<div class="card"><h2>🔒 Ton accès</h2>
    <p class="muted">Téléphone perdu ou lien transféré ? Crée un nouveau lien : l'ancien ne marchera plus nulle part.</p>
    <div class="stack full">${postButton('/ecran/salon/liens', 'Nouveau lien pour moi', { action: 'moi' }, 'accent', 'Créer un nouveau lien ? L’ancien ne marchera plus.')}
    ${postButton('/ecran/deconnexion', 'Se déconnecter', {}, 'outline-red', 'Te déconnecter de cet écran ?')}</div></div>`;

  return page(
    s.name,
    html`${tabs('salon', [['equipe', 'Équipe'], ['fiche', 'Fiche salon'], ['bilan', 'Bilan'], ['acces', 'Mon accès']])}${flashBox(v.flash)}
      <div data-panel="equipe">${team}${referral}</div>
      <div data-panel="fiche" hidden>${fiche}</div>
      <div data-panel="bilan" hidden>${summary}</div>
      <div data-panel="acces" hidden>${me}</div>`,
  );
}

/** Le lien n'est montré qu'une fois, juste après sa création. */
export function newLinkPage(opts: { who: string; url: string; personalPhone: string | null; backHref: string }): string {
  const text = `Ton lien Fade, garde-le pour toi : ${opts.url}`;
  const share = opts.personalPhone
    ? `https://wa.me/${opts.personalPhone}?text=${encodeURIComponent(text)}`
    : `https://wa.me/?text=${encodeURIComponent(text)}`;
  return page(
    'Nouveau lien',
    html`<div class="card stack"><h2>Nouveau lien pour ${opts.who}</h2><div>L'ancien lien ne marche plus. <b>Ce lien ne sera plus affiché</b> : envoie-le maintenant.</div>
      <input type="text" id="lien" readonly value="${opts.url}">
      <button type="button" class="light" onclick="navigator.clipboard.writeText(document.getElementById('lien').value);this.textContent='Copié ✓'">Copier</button>
      <a class="btn green" target="_blank" rel="noopener" href="${share}">Envoyer par WhatsApp</a></div>
    <a class="btn light full" href="${opts.backHref}">Retour</a>`,
    { title: 'Nouveau lien', left: pill(opts.backHref, '‹ Retour') },
  );
}
