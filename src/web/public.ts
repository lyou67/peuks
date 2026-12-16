/**
 * Page publique d'un RDV : « est-ce que mon barber a du retard ? » (CLAUDE.md §4.5).
 *
 *   GET /r/:code         la page
 *   GET /r/:code/etat    les mêmes textes en JSON, relus toutes les 30 s par la page
 *
 * Lien secret, sans connexion. AUCUNE donnée personnelle : ni prénom du client, ni numéro, ni
 * prestation. Seulement le prénom du barber et une heure de passage.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { eq } from 'drizzle-orm';
import { loadDayDelay } from '../agenda/delays.js';
import { parisDate } from '../agenda/time.js';
import type { Db } from '../db/client.js';
import { appointments, barbers } from '../db/schema.js';
import { fr } from '../messages/fr.js';
import { html, page, Raw } from './html.js';

export interface PublicDeps {
  db: Db;
  now: () => Date;
}

export interface PublicState {
  titre: string;
  detail: string;
  /** « Ça avance : tu peux venir à … si t'es dispo », sinon vide. */
  note: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIN = 60_000;

export async function loadPublicState(db: Db, token: string, now: Date): Promise<PublicState | null> {
  if (!UUID.test(token)) return null;
  const [a] = await db
    .select({
      id: appointments.id,
      status: appointments.status,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      notified: appointments.notifiedShiftMinutes,
      clientLate: appointments.clientLateDecision,
      barberId: appointments.barberId,
      barberName: barbers.firstName,
    })
    .from(appointments)
    .innerJoin(barbers, eq(barbers.id, appointments.barberId))
    .where(eq(appointments.publicToken, token));
  if (!a) return null;

  const t = fr.pageRetard;
  if (a.status === 'annule') return { titre: t.annule, detail: '', note: '' };
  if (a.status !== 'confirme' && a.status !== 'non_confirme') return { titre: t.passe, detail: '', note: '' };
  const day = parisDate(a.startsAt);
  const today = parisDate(now);
  if (day > today) return { titre: t.plusTard(a.barberName, a.startsAt), detail: t.reviens, note: '' };
  if (day < today) return { titre: t.passe, detail: '', note: '' };

  const delay = await loadDayDelay(db, a.barberId, day, now);
  const shift = delay.shifts.find((s) => s.id === a.id);
  if (!shift || shift.newEndsAt.getTime() <= now.getTime()) return { titre: t.passe, detail: '', note: '' };

  // On ne fait jamais venir plus tôt : l'heure affichée reste celle qu'on lui a donnée.
  const told = new Date(a.startsAt.getTime() + a.notified * MIN);
  const earlier = a.notified > 0 && shift.shiftMinutes < a.notified;
  const expected = earlier ? told : shift.newStartsAt;
  const late = Math.round((expected.getTime() - a.startsAt.getTime()) / MIN);
  if (late <= 0) return { titre: t.aLHeure(a.barberName), detail: t.passageA(a.startsAt), note: '' };
  return {
    titre: a.clientLate ? t.decale : t.retard(a.barberName, late),
    detail: t.passageVers(expected),
    note: earlier && shift.newStartsAt.getTime() > now.getTime() ? fr.peutVenirPlusTot(shift.newStartsAt) : '',
  };
}

/** Relit les textes toutes les 30 s, et dès que la page revient à l'écran. */
const POLL = `(function(){
  function maj(){
    fetch(location.pathname.replace(/\\/+$/,'')+'/etat',{cache:'no-store'}).then(function(r){return r.ok?r.json():null}).then(function(s){
      if(!s)return;
      ['titre','detail','note'].forEach(function(k){var e=document.getElementById(k);e.textContent=s[k];e.hidden=!s[k]});
    }).catch(function(){});
  }
  setInterval(maj,30000);
  document.addEventListener('visibilitychange',function(){if(!document.hidden)maj()});
})();`;

function render(s: PublicState): string {
  return page(
    'Peuks',
    html`<div class="card" style="text-align:center">
      <h2 id="titre" aria-live="polite">${s.titre}</h2>
      <p id="detail" ${s.detail ? null : html`hidden`}>${s.detail}</p>
      <p id="note" class="muted" ${s.note ? null : html`hidden`}>${s.note}</p>
    </div>
    <p class="muted" style="text-align:center">${fr.pageRetard.majAuto}</p>
    <script>${new Raw(POLL)}</script>`,
    { title: 'Peuks' },
  );
}

export async function publicRoutes(app: FastifyInstance, deps: PublicDeps): Promise<void> {
  const headers = (reply: FastifyReply) =>
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').header('x-robots-tag', 'noindex').header('x-frame-options', 'DENY');

  app.get('/r/:code', async (req, reply) => {
    const state = await loadPublicState(deps.db, (req.params as { code: string }).code, deps.now());
    if (!state) return headers(reply).code(404).type('text/html; charset=utf-8').send(page('Peuks', html`<div class="card">${fr.pageRetard.invalide}</div>`));
    return headers(reply).type('text/html; charset=utf-8').send(render(state));
  });

  app.get('/r/:code/etat', async (req, reply) => {
    const state = await loadPublicState(deps.db, (req.params as { code: string }).code, deps.now());
    if (!state) return headers(reply).code(404).send({});
    return headers(reply).send(state);
  });
}
