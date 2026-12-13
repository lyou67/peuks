/**
 * Pages de l'écran barber (HTML pour mobile, généré par le serveur, sans framework).
 * Textes de l'écran = pour le barber et le gérant. Les textes envoyés aux CLIENTS (messages
 * pré-remplis des liens wa.me) restent dans src/messages/fr.ts.
 */
import type { PlanningAppt, PlanningBlock } from '../agenda/day.js';
import type { Shift } from '../agenda/delays.js';
import { formatRanges, SERVICE_NAME_MAX, SLOT_STEPS } from '../agenda/settings.js';
import { parisParts } from '../agenda/time.js';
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
  imprevu: 'Imprévu enregistré : préviens les clients ci-dessous.',
  presence: 'Noté.',
  horaires: 'Horaires enregistrés.',
  reglages: 'Réglages enregistrés.',
  prestation: 'Prestation enregistrée.',
  fiche: 'Fiche enregistrée.',
  lien_coupe: 'Lien coupé : il ne marche plus.',
};

const flashBox = (f: Flash | null) => (f ? html`<div class="card ${f.kind}">${f.text}</div>` : null);

const waLink = (waId: string | null, text: string) =>
  waId ? html`<a class="btn green" target="_blank" rel="noopener" href="${`https://wa.me/${waId}?text=${encodeURIComponent(text)}`}">Ouvrir WhatsApp</a>` : html`<span class="muted">numéro inconnu</span>`;

const hhmm = (d: Date) => {
  const p = parisParts(d);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};

const STATUS_LABEL: Record<string, string> = {
  confirme: '',
  non_confirme: 'non confirmé',
  honore: 'venu ✓',
  lapin: 'lapin',
  annule: 'annulé',
};

const BLOCK_LABEL = { bloque: 'Bloqué', jour_off: 'Jour off', imprevu: 'Imprévu' } as const;

export const errorPage = (title: string, text: string) =>
  page(title, html`<h1>${title}</h1><div class="card">${text}</div>`);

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
  appts: { appt: PlanningAppt; shift: Shift | null; canMark: boolean }[];
  delayNotices: { appt: PlanningAppt; shift: Shift }[];
  earlier: { appt: PlanningAppt; at: Date }[];
  imprevu: PlanningAppt[];
  blocks: PlanningBlock[];
  defaults: { imprevuStart: string; imprevuEnd: string };
  flash: Flash | null;
}

export function planningPage(v: PlanningView): string {
  const base = `/ecran/barber/${v.barber.id}`;
  const q = (extra: Record<string, string> = {}) => ({ jour: v.day, ...extra });
  const name = (a: PlanningAppt) => a.clientFirstName ?? 'Client';

  const delayCard = v.delay
    ? html`<div class="card"><div class="row"><div class="grow"><h2>Retard</h2>
        <div class="big ${v.delay.currentMinutes > 0 ? 'late' : ''}">${v.delay.currentMinutes > 0 ? `${v.delay.currentMinutes} min` : "À l'heure"}</div>
        ${v.delay.declaredMinutes > 0 && v.delay.currentMinutes === 0 ? html`<div class="muted">Les ${v.delay.declaredMinutes} min déclarées ont été absorbées par un trou du planning.</div>` : null}
        </div></div>
        <div class="row" style="margin-top:8px">
          ${postButton(`${base}/retard`, '+10', { kind: 'plus_10' })}
          ${postButton(`${base}/retard`, '+20', { kind: 'plus_20' })}
          ${postButton(`${base}/retard`, '−10', { kind: 'moins_10' }, 'light')}
          ${postButton(`${base}/retard`, "À l'heure", { kind: 'a_l_heure' }, 'light')}
        </div></div>`
    : null;

  const noticeCard =
    v.delayNotices.length + v.earlier.length > 0
      ? html`<div class="card"><h2>À prévenir (retard de plus de 10 min)</h2>
        <p class="muted">Pour l'instant, c'est toi qui préviens : ouvre WhatsApp (le message est prêt), envoie, puis coche « Prévenu ».</p>
        ${v.delayNotices.map(
          ({ appt, shift }) => html`<div class="appt"><div><b>${name(appt)}</b> · ${heure(appt.startsAt)} → <span class="late">${heure(shift.newStartsAt)}</span></div>
            <div class="row">${waLink(appt.clientWaId, fr.barberEcrit.retard(appt.clientFirstName, appt.startsAt, shift.newStartsAt))}
            ${postButton(`${base}/retard/prevenu`, '✓ Prévenu', q({ rdv: appt.id }), 'light')}</div></div>`,
        )}
        ${v.earlier.map(
          ({ appt, at }) => html`<div class="appt"><div><b>${name(appt)}</b> peut venir à ${heure(at)} <span class="muted">(prévenu +${appt.notifiedShiftMinutes} min, pas d'obligation)</span></div>
            <div class="row">${waLink(appt.clientWaId, fr.barberEcrit.plusTot(appt.clientFirstName, at))}</div></div>`,
        )}</div>`
      : null;

  const imprevuCard =
    v.imprevu.length > 0
      ? html`<div class="card"><h2>Imprévu : clients à prévenir</h2>
        <p class="muted">Le RDV reste valable tant que tu n'as pas coché « Prévenu ». Cocher annule le RDV.</p>
        ${v.imprevu.map(
          (a) => html`<div class="appt"><div><b>${name(a)}</b> · ${heure(a.startsAt)}${a.serviceName ? ` · ${a.serviceName}` : ''}</div>
            ${
              a.imprevuNotifiedAt
                ? html`<div class="muted">✓ prévenu, RDV annulé</div>`
                : html`<div class="row">${waLink(a.clientWaId, fr.barberEcrit.imprevu(a.clientFirstName, a.startsAt, v.isToday))}
                  ${postButton(`${base}/imprevu/prevenu`, '✓ Prévenu (annule le RDV)', q({ rdv: a.id }), 'red')}</div>`
            }</div>`,
        )}</div>`
      : null;

  const apptList = html`<div class="card"><h2>RDV</h2>
    ${v.appts.length === 0 ? html`<div class="muted">Aucun RDV.</div>` : null}
    ${v.appts.map(({ appt, shift, canMark }) => {
      const shifted = shift && shift.shiftMinutes > 0;
      return html`<div class="appt"><div class="row"><div class="grow">
        <b>${heure(appt.startsAt)}</b>${shifted ? html` → <span class="late">${heure(shift.newStartsAt)}</span>` : null}
        · ${name(appt)}${appt.serviceName ? ` · ${appt.serviceName}` : ''} <span class="muted">${prix(appt.priceCents)}</span>
        ${STATUS_LABEL[appt.status] ? html` <span class="badge">${STATUS_LABEL[appt.status]}</span>` : null}</div></div>
        ${
          canMark
            ? html`<div class="row" style="margin-top:4px">
              ${postButton(`${base}/presence`, 'Venu', q({ rdv: appt.id, resultat: 'honore' }), appt.status === 'honore' ? 'green' : 'light')}
              ${postButton(`${base}/presence`, 'Lapin', q({ rdv: appt.id, resultat: 'lapin' }), appt.status === 'lapin' ? 'red' : 'light')}</div>`
            : null
        }</div>`;
    })}</div>`;

  const blocksCard = html`<div class="card"><h2>Bloquer</h2>
    ${v.blocks.map(
      (b) => html`<div class="appt row"><div class="grow">${BLOCK_LABEL[b.kind]} · ${b.kind === 'jour_off' ? 'toute la journée' : `${heure(b.startsAt)} – ${heure(b.endsAt)}`}${b.reason ? html` <span class="muted">(${b.reason})</span>` : null}</div>
        ${postButton(`${base}/debloquer`, 'Supprimer', q({ bloc: b.id }), 'light')}</div>`,
    )}
    <form method="post" action="${`${base}/bloquer`}">
      <input type="hidden" name="jour" value="${v.day}">
      <div class="row"><label>De <input type="time" name="debut" step="300"></label><label>à <input type="time" name="fin" step="300"></label></div>
      <label><input type="checkbox" name="journee"> Toute la journée (jour off)</label>
      <input type="text" name="raison" maxlength="100" placeholder="Raison (facultatif, pour toi)">
      <div style="margin-top:8px"><button>Bloquer</button></div>
      <p class="muted">Impossible s'il y a déjà un RDV : utilise alors « Imprévu ».</p>
    </form></div>`;

  const imprevuForm = html`<div class="card"><h2>Imprévu</h2>
    <form method="post" action="${`${base}/imprevu`}">
      <input type="hidden" name="jour" value="${v.day}">
      <div class="row"><label>De <input type="time" name="debut" step="300" value="${v.defaults.imprevuStart}" required></label>
      <label>à <input type="time" name="fin" step="300" value="${v.defaults.imprevuEnd}" required></label></div>
      <p class="muted">Plus personne ne pourra réserver sur cette plage. Les clients déjà pris s'affichent pour que tu les préviennes.</p>
      <button class="red">Déclarer un imprévu</button>
    </form></div>`;

  return page(
    `${v.barber.firstName} · planning`,
    html`<nav class="row">${v.viewerIsManager ? html`<a href="/ecran">← Salon</a>` : null}<a href="${`${base}/reglages`}">Réglages</a>
      ${v.viewerIsManager ? null : postButton('/ecran/deconnexion', 'Se déconnecter', {}, 'light')}</nav>
    <h1>${v.barber.firstName} · ${majuscule(jourLong(v.day))}</h1>
    <div class="row"><a class="btn light" href="${`${base}?jour=${v.prevDay}`}">◂</a>
      ${v.isToday ? null : html`<a class="btn light" href="${base}">Aujourd'hui</a>`}
      <a class="btn light" href="${`${base}?jour=${v.nextDay}`}">▸</a>
      <span class="muted">${v.hours.length ? formatRanges(v.hours) : 'Pas d’horaires ce jour-là'}</span></div>
    ${flashBox(v.flash)}${delayCard}${noticeCard}${imprevuCard}${apptList}${blocksCard}${imprevuForm}`,
  );
}

export const timeInput = hhmm;

// ---------------------------------------------------------------------------
// Réglages d'un barber
// ---------------------------------------------------------------------------

const WEEKDAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const NOTICE_CHOICES = [0, 30, 60, 120, 180, 1440];

export interface SettingsView {
  barber: { id: string; firstName: string; status: string; slotStepMinutes: number; minBookingNoticeMinutes: number };
  canEditSchedule: boolean;
  canEditRenterProfile: boolean;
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

  const hoursCard = html`<div class="card"><h2>Horaires</h2>
    <p class="muted">Une plage par morceau de journée, la coupure = la pause. Ex. <b>10h-13h, 14h-19h</b>. Vendredi : pense à la pause de la prière. Vide = fermé.</p>
    <form method="post" action="${`${base}/horaires`}">
      ${WEEKDAYS.map((label, i) => html`<label>${label}<input type="text" name="${`j${i + 1}`}" value="${dayValue(i + 1)}" ${ro ? html`disabled` : null}></label>`)}
      ${ro ? null : html`<button>Enregistrer les horaires</button>`}
    </form></div>`;

  const bookingCard = html`<div class="card"><h2>Créneaux proposés</h2>
    <form method="post" action="${`${base}/reglages`}">
      <label>Un créneau toutes les
        <select name="ecart" ${ro ? html`disabled` : null}>${SLOT_STEPS.map((s) => html`<option value="${s}" ${s === v.barber.slotStepMinutes ? html`selected` : null}>${s} min</option>`)}</select></label>
      <label>Pas de RDV dans les
        <select name="delai" ${ro ? html`disabled` : null}>${[...new Set([...NOTICE_CHOICES, v.barber.minBookingNoticeMinutes])].sort((a, b) => a - b).map(
          (s) => html`<option value="${s}" ${s === v.barber.minBookingNoticeMinutes ? html`selected` : null}>${s === 0 ? '0 min' : s % 60 === 0 ? `${s / 60} h` : `${s} min`}</option>`,
        )}</select> qui viennent</label>
      ${ro ? null : html`<button>Enregistrer</button>`}
    </form></div>`;

  const serviceForm = (s: SettingsView['services'][number] | null) => html`<form method="post" action="${`${base}/prestations`}" class="appt">
      ${s ? html`<input type="hidden" name="id" value="${s.id}">` : null}
      <input type="text" name="nom" maxlength="${SERVICE_NAME_MAX}" value="${s?.name ?? ''}" placeholder="Nom (ex. Coupe + barbe)" ${ro ? html`disabled` : null} required>
      <div class="row"><label>Durée <input type="number" name="duree" min="5" max="480" step="5" value="${s?.durationMinutes ?? 30}" style="width:80px" ${ro ? html`disabled` : null}> min</label>
      <label>Prix <input type="text" inputmode="decimal" name="prix" value="${s ? euros(s.priceCents) : ''}" style="width:80px" ${ro ? html`disabled` : null} required> €</label>
      ${s ? html`<label><input type="checkbox" name="actif" ${s.active ? html`checked` : null} ${ro ? html`disabled` : null}> proposée</label>` : html`<input type="hidden" name="actif" value="on">`}</div>
      ${ro ? null : html`<button class="${s ? 'light' : ''}">${s ? 'Enregistrer' : 'Ajouter'}</button>`}
    </form>`;

  const servicesCard = html`<div class="card"><h2>Prestations</h2>
    <p class="muted">${SERVICE_NAME_MAX} caractères max (sinon WhatsApp coupe le nom).</p>
    ${v.services.map((s) => serviceForm(s))}${ro ? null : serviceForm(null)}</div>`;

  const renterCard = v.canEditRenterProfile
    ? html`<div class="card"><h2>Ta fiche (vue par tes clients)</h2>
      <p class="muted">L'adresse et l'accès viennent du salon. Le reste est à toi. Tout est facultatif.</p>
      <form method="post" action="${`${base}/fiche`}">
        <label>Moyens de paiement <input type="text" name="paiement" maxlength="120" value="${v.renter.paymentMethods ?? ''}"></label>
        <label>Tarifs affichés <input type="text" name="tarifs" maxlength="300" value="${v.renter.displayedPrices ?? ''}"></label>
        <label>Âge minimum enfant <input type="number" name="age" min="1" max="17" value="${v.renter.childMinAge ?? ''}" style="width:80px"> ans</label>
        <label>Règle en cas de retard <input type="text" name="retard" maxlength="200" value="${v.renter.latePolicy ?? ''}"></label>
        <button>Enregistrer ma fiche</button>
      </form></div>`
    : null;

  return page(
    `${v.barber.firstName} · réglages`,
    html`<nav class="row">${v.viewerIsManager ? html`<a href="/ecran">← Salon</a>` : null}<a href="${base}">← Planning</a></nav>
      <h1>Réglages de ${v.barber.firstName}</h1>
      ${ro ? html`<div class="card muted">Tes horaires, prestations et prix sont réglés par le gérant du salon.</div>` : null}
      ${flashBox(v.flash)}${hoursCard}${bookingCard}${servicesCard}${renterCard}`,
  );
}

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

  const team = html`<div class="card"><h2>Équipe</h2>
    ${v.team.map((b) =>
      b.status === 'loueur'
        ? html`<div class="appt"><b>${b.firstName}</b> <span class="badge">loueur</span><div class="muted">Fauteuil occupé : ${occ(b.occupancyPercent)}. Son agenda, ses horaires et ses prix sont à lui.</div></div>`
        : html`<div class="appt"><div class="row"><b class="grow">${b.firstName}</b>
            <a class="btn light" href="${`/ecran/barber/${b.id}`}">Planning</a><a class="btn light" href="${`/ecran/barber/${b.id}/reglages`}">Réglages</a></div>
            <div class="muted">Occupation : ${occ(b.occupancyPercent)} · Lien : ${b.link?.active ? lastUse(b.link.lastUsedAt) : 'aucun lien actif'}</div>
            <div class="row" style="margin-top:4px">
              ${b.link?.active ? postButton('/ecran/salon/liens', 'Couper son lien', { barber: b.id, action: 'couper' }, 'light') : null}
              ${postButton('/ecran/salon/liens', b.link?.active ? 'Nouveau lien (coupe l’ancien)' : 'Créer son lien', { barber: b.id, action: 'nouveau' })}
            </div></div>`,
    )}</div>`;

  const fiche = html`<div class="card"><h2>Fiche du salon</h2>
    <p class="muted">Ce que voient les clients dans « ℹ️ Infos du salon ». Tout est facultatif.</p>
    <form method="post" action="/ecran/salon/fiche">
      <label>Adresse <input type="text" name="adresse" maxlength="150" value="${s.address ?? ''}"></label>
      <label>Accès (métro, étage, code) <input type="text" name="acces" maxlength="120" value="${s.accessInfo ?? ''}"></label>
      <label>Moyens de paiement <input type="text" name="paiement" maxlength="120" value="${s.paymentMethods ?? ''}"></label>
      <label>Tarifs affichés <input type="text" name="tarifs" maxlength="300" value="${s.displayedPrices ?? ''}"></label>
      <label>Âge minimum enfant <input type="number" name="age" min="1" max="17" value="${s.childMinAge ?? ''}" style="width:80px"> ans</label>
      <label>Règle en cas de retard <input type="text" name="retard" maxlength="200" value="${s.latePolicy ?? ''}"></label>
      <label>Lien d'avis Google <input type="url" name="avis" maxlength="300" value="${s.googleReviewUrl ?? ''}" placeholder="https://…"></label>
      <label><input type="checkbox" name="ps_avis" ${s.reviewPsEnabled ? html`checked` : null}> Ajouter « Un avis Google aide beaucoup le salon » en bas de « C'est calé »</label>
      <button>Enregistrer la fiche</button>
    </form></div>`;

  const me = html`<div class="card"><h2>Ton accès</h2>
    <p class="muted">Téléphone perdu ou lien transféré ? Crée un nouveau lien : l'ancien ne marchera plus nulle part.</p>
    <div class="row">${postButton('/ecran/salon/liens', 'Nouveau lien pour moi', { action: 'moi' }, 'light')}
    ${postButton('/ecran/deconnexion', 'Se déconnecter', {}, 'light')}</div></div>`;

  return page(s.name, html`<h1>${s.name}</h1>${flashBox(v.flash)}${team}${fiche}${me}`);
}

/** Le lien n'est montré qu'une fois, juste après sa création. */
export function newLinkPage(opts: { who: string; url: string; personalPhone: string | null; backHref: string }): string {
  const text = `Ton lien Fade, garde-le pour toi : ${opts.url}`;
  const share = opts.personalPhone
    ? `https://wa.me/${opts.personalPhone}?text=${encodeURIComponent(text)}`
    : `https://wa.me/?text=${encodeURIComponent(text)}`;
  return page(
    'Nouveau lien',
    html`<h1>Nouveau lien pour ${opts.who}</h1>
    <div class="card"><p>L'ancien lien ne marche plus. <b>Ce lien ne sera plus affiché</b> : envoie-le maintenant.</p>
      <input type="text" id="lien" readonly value="${opts.url}">
      <div class="row" style="margin-top:8px">
        <button type="button" class="light" onclick="navigator.clipboard.writeText(document.getElementById('lien').value);this.textContent='Copié ✓'">Copier</button>
        <a class="btn green" target="_blank" rel="noopener" href="${share}">Envoyer par WhatsApp</a>
      </div></div>
    <a class="btn light" href="${opts.backHref}">Retour</a>`,
  );
}

