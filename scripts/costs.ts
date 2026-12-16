/**
 * Coût Meta du mois (par numéro, par RDV, payants contre gratuits), puis de la semaine par salon
 * (dimanche 20h → dimanche 20h, comme le bilan). LECTURE SEULE (n'écrit rien).
 *
 *   npm run couts                     (mois en cours, heure de Paris)
 *   npm run couts -- --mois 2026-12
 *   npm run couts -- --mois 2026-12 --detail     (une ligne par RDV)
 *
 * Tarifs : variables META_PRICE_*_EUR du .env (recopiées depuis la grille de prix de Meta).
 * Un message n'est compté payant que si Meta l'a dit dans son webhook de statut (pricing.type).
 */
import { parseArgs } from 'node:util';
import { addDays, parisDate } from '../src/agenda/time.js';
import { currentSunday, periodEndingOn } from '../src/summary/period.js';
import { jourCourt } from '../src/messages/fr.js';
import { loadDotEnv, readMetaPrices } from '../src/config.js';
import { formatMicros, loadCostReport, loadSalonCosts, type CostBucket } from '../src/costs/costs.js';
import { createDb } from '../src/db/client.js';

loadDotEnv();

const { values } = parseArgs({
  options: { mois: { type: 'string' }, detail: { type: 'boolean', default: false } },
});

const url = process.env.DATABASE_URL?.trim();
if (!url) {
  console.error('DATABASE_URL manquante (voir .env.example).');
  process.exit(1);
}
const month = values.mois ?? parisDate(new Date()).slice(0, 7);
const prices = readMetaPrices(process.env);

function line(label: string, b: CostBucket): string {
  const cost = b.sansTarif > 0 ? `${formatMicros(b.costMicros)} + ${b.sansTarif} sans tarif` : formatMicros(b.costMicros);
  return (
    `${label.padEnd(22)} ${String(b.messages).padStart(5)} msg · ${String(b.templates).padStart(4)} modèles · ` +
    `payants ${b.payants} · gratuits ${b.gratuits} (dont ${b.freeTier} du quota) · ` +
    `inconnus ${b.inconnus} · simulés ${b.simules} · échecs ${b.echecs} → ${cost}`
  );
}

const { db, close } = createDb(url);
try {
  const r = await loadCostReport(db, month, prices);
  console.log(`\nCoût Meta — ${month} (heure de Paris)\n`);
  const missing = (['utility', 'service', 'marketing'] as const).filter((c) => prices[c] === undefined);
  if (missing.length > 0) console.log(`⚠️  Tarif non renseigné pour : ${missing.join(', ')} (META_PRICE_*_EUR dans .env)\n`);

  console.log(line('TOTAL', r.total));
  console.log(
    `RDV pris par le bot : ${r.bookings} → coût par RDV : ${
      r.costPerBookingMicros === null ? '—' : formatMicros(r.costPerBookingMicros)
    } (objectif < 0,0400 €)\n`,
  );

  console.log('Par numéro (quota : 1 000 messages de service gratuits par numéro et par mois)');
  for (const [label, b] of r.byNumber) console.log('  ' + line(label, b));

  console.log(`\nMessages liés à un RDV : ${r.byAppointment.size} RDV ; sans RDV : ${r.withoutAppointment.messages} messages`);
  if (values.detail) {
    for (const [id, b] of r.byAppointment) console.log('  ' + line(`RDV ${id.slice(0, 8)}`, b));
  }
  const now = new Date();
  const thisSunday = currentSunday(now);
  for (const [title, sunday] of [['Semaine dernière', addDays(thisSunday, -7)], ['Semaine en cours', thisSunday]] as const) {
    console.log(`\n${title} par salon (${jourCourt(addDays(sunday, -7))} 20h → ${jourCourt(sunday)} 20h)`);
    const bySalon = await loadSalonCosts(db, periodEndingOn(sunday), prices);
    if (bySalon.size === 0) console.log('  aucun message');
    for (const [name, b] of bySalon) console.log('  ' + line(name, b));
  }
  console.log('\n« inconnus » = Meta n’a pas encore envoyé le statut avec la facturation.');
} finally {
  await close();
}
