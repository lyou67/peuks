/**
 * ESSAI DU FORMULAIRE (lot A : le design). Salon, prix et horaires INVENTÉS : ni base, ni vrai RDV.
 * Les écrans (form.ts) et le calcul des créneaux (agenda/slots.ts) sont, eux, les vrais.
 *
 * Pour voir tous les cas :
 * - Karim a un supplément, Yanis n'en a pas ;
 * - chez Karim, après-demain est complet et le jour d'après n'a presque plus de place ;
 * - la première fois qu'on confirme 17h, le créneau « vient d'être pris ».
 */
import { randomBytes, type KeyObject } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { computeDaySlotDetails, countPlaces, suggestSlots, type Interval, type SlotRules } from '../agenda/slots.js';
import { addDays, parisDate, parisDateTime, parisParts, timeToMinutes } from '../agenda/time.js';
import { confirmationScreen } from '../bot/screens.js';
import { fr } from '../messages/fr.js';
import { renderBanner } from './banner.js';
import { flowDone, registerFlowEndpoint, str, type FlowRequest, type FlowScreen, type Mesure } from './endpoint.js';
import {
  attenteScreen,
  chosenDay,
  chosenHours,
  FIRST_HOURS,
  hourId,
  horaireScreen,
  MORE_DAYS,
  recapScreen,
  reserverScreen,
  tappedHour,
  type FormService,
} from './form.js';

export const ESSAI_PATH = '/formulaire/essai';
export const TOKEN_TTL_MS = 60 * 60_000;
const FIRST_DAYS = 7;
const ALL_DAYS = 19;

const SALON = 'Chez Yanis';
const SERVICES: FormService[] = [
  { id: 'degrade', name: 'Dégradé', minutes: 30, cents: 2000 },
  { id: 'ciseaux', name: 'Coupe ciseaux', minutes: 30, cents: 1800 },
  { id: 'degrade_barbe', name: 'Dégradé + barbe', minutes: 45, cents: 2800 },
  { id: 'barbe', name: 'Barbe', minutes: 15, cents: 1200 },
];
/** Déjà pris, jour après jour à partir d'aujourd'hui (« * » : toute la journée). Ensuite : rien. */
const BARBERS: { id: string; name: string; supplements: FormService[]; taken: string[][] }[] = [
  {
    id: 'karim',
    name: 'Karim',
    supplements: [
      { id: 'contours', name: 'Contours', minutes: 10, cents: 500 },
      { id: 'soin', name: 'Soin barbe', minutes: 10, cents: 700 },
    ],
    taken: [
      ['09:30-16:00', '17:00-18:00'],
      ['10:30-11:15', '14:30-16:15', '17:30-18:15'],
      ['*'],
      ['09:30-11:30', '12:00-17:00', '17:30-20:00'],
      ['10:00-13:30', '15:00-15:45'],
    ],
  },
  { id: 'yanis', name: 'Yanis', supplements: [], taken: [['*'], ['10:00-12:00', '14:00-15:00'], ['11:00-19:00'], [], ['*']] },
];
const HOURS = Array.from({ length: 7 }, (_, i) => i + 1).flatMap((weekday) => [
  { weekday, startTime: '09:30', endTime: '12:30' },
  { weekday, startTime: '13:30', endTime: '20:00' },
]);

interface Session {
  expiresAt: number;
  used: boolean;
  barberId: string;
  serviceId: string;
  supplementIds: string[];
  day: string;
  hour: string;
  /** Jour complet pour lequel il regarde la liste d'attente. */
  waitDay: string;
  allDays: boolean;
  allHours: boolean;
  /** Créneaux « pris entre-temps ». */
  gone: Set<string>;
  onDone?: ((message: string) => void) | undefined;
}

export interface EssaiOptions {
  privateKey: KeyObject;
  appSecret: string;
  now?: () => Date;
  onMesure?: (m: Mesure) => void;
  onClientError?: (error: string) => void;
}

export function createEssaiServer(opts: EssaiOptions): { app: FastifyInstance; newToken(onDone?: (message: string) => void): string } {
  const now = opts.now ?? (() => new Date());
  const sessions = new Map<string, Session>();
  const banner = renderBanner({ salon: SALON, subtitle: 'Barbershop' });
  const firstDay = () => parisDate(now());

  const barberOf = (id: string) => BARBERS.find((b) => b.id === id) ?? BARBERS[0]!;

  /** Prestation et suppléments choisis, additionnés. */
  function choice(s: Session) {
    const service = SERVICES.find((x) => x.id === s.serviceId) ?? SERVICES[0]!;
    const all = [service, ...barberOf(s.barberId).supplements.filter((x) => s.supplementIds.includes(x.id))];
    return {
      names: all.map((x) => x.name),
      minutes: all.reduce((sum, x) => sum + x.minutes, 0),
      cents: all.reduce((sum, x) => sum + x.cents, 0),
    };
  }

  function slotsOf(barberId: string, date: string, minutes: number, gone: Set<string>) {
    const offset = Math.round((Date.parse(date) - Date.parse(firstDay())) / 86_400_000);
    const at = (time: string) => parisDateTime(date, timeToMinutes(time));
    const busy: Interval[] = (barberOf(barberId).taken[offset] ?? []).map((range) => {
      const [start, end] = range === '*' ? ['00:00', '23:59'] : (range.split('-') as [string, string]);
      return { start: at(start), end: at(end) };
    });
    for (const id of gone) busy.push({ start: new Date(id), end: new Date(Date.parse(id) + 30 * 60_000) });
    const rules: SlotRules = { workingHours: HOURS, busy, durationMinutes: minutes, stepMinutes: 15, notBefore: now(), minServiceMinutes: 15 };
    return computeDaySlotDetails(date, rules);
  }

  function nextOf(barberId: string): Date | null {
    for (let i = 0; i < FIRST_DAYS; i++) {
      const [first] = slotsOf(barberId, addDays(firstDay(), i), 30, new Set());
      if (first) return first.start;
    }
    return null;
  }

  const reserver = (s: Session) =>
    reserverScreen({
      salon: SALON,
      banner,
      today: firstDay(),
      barbers: BARBERS.map((b) => ({ id: b.id, name: b.name, next: nextOf(b.id) })),
      barberId: s.barberId,
      services: SERVICES,
      serviceId: s.serviceId,
      supplements: barberOf(s.barberId).supplements,
      supplementIds: s.supplementIds,
    });

  function horaire(s: Session, error?: string): FlowScreen {
    const { minutes } = choice(s);
    const days = Array.from({ length: s.allDays ? ALL_DAYS : FIRST_DAYS }, (_, i) => addDays(firstDay(), i)).map((date) => ({
      date,
      full: slotsOf(s.barberId, date, minutes, s.gone).length === 0,
    }));
    if (!days.some((d) => d.date === s.day && !d.full)) s.day = days.find((d) => !d.full)?.date ?? days[0]!.date;
    const slots = slotsOf(s.barberId, s.day, minutes, s.gone);
    const hours = s.allHours ? slots.map((x) => x.start) : suggestSlots(slots, FIRST_HOURS);
    return horaireScreen({
      today: firstDay(),
      days,
      moreDays: !s.allDays,
      day: s.day,
      hours,
      hour: s.hour,
      moreHours: hours.length < slots.length,
      places: countPlaces(slots.map((x) => x.start), minutes),
      error,
    });
  }

  function answer({ action, token, data }: FlowRequest): FlowScreen | null {
    const s = sessions.get(token);
    if (!s || s.used || s.expiresAt < now().getTime()) return null;
    const finish = (message: string) => {
      s.used = true;
      s.onDone?.(message);
      return flowDone(token);
    };
    if (action === 'BACK') return horaire(s);
    if (action !== 'data_exchange') return reserver(s);

    switch (data.etape) {
      case 'barber':
      case 'prestation':
        s.barberId = barberOf(str(data.barber) || s.barberId).id;
        s.serviceId = str(data.prestation) || s.serviceId;
        s.supplementIds = Array.isArray(data.supplements) ? data.supplements.map(str) : [];
        if (data.etape === 'barber') return reserver(s);
        s.allHours = false;
        s.hour = '';
        return horaire(s);
      case 'jour': {
        const day = chosenDay(data.jour, s.day);
        if (day === MORE_DAYS) {
          s.allDays = true;
          return horaire(s);
        }
        if (slotsOf(s.barberId, day, choice(s).minutes, s.gone).length === 0) {
          s.waitDay = day;
          return attenteScreen({ barber: barberOf(s.barberId).name, date: day, colleagues: [], canChooseAny: false });
        }
        if (day !== s.day) {
          s.allHours = false;
          s.hour = '';
        }
        s.day = day;
        return horaire(s);
      }
      case 'toutes':
        s.allHours = true;
        return horaire(s);
      case 'choix':
        s.hour = tappedHour(data.heures, s.hour);
        return horaire(s);
      case 'heure': {
        const hours = chosenHours(data);
        if (hours.length !== 1) return horaire(s, hours.length === 0 ? fr.formulaire.choisisUneHeure : fr.formulaire.uneSeuleHeure);
        const { names, minutes, cents } = choice(s);
        const start = slotsOf(s.barberId, s.day, minutes, s.gone).find((x) => hourId(x.start) === hours[0])?.start;
        if (!start) return horaire(s, fr.formulaire.vientDEtrePris);
        s.hour = hourId(start);
        return recapScreen({ salon: SALON, banner, start, barber: barberOf(s.barberId).name, services: names, minutes, cents });
      }
      case 'confirmer': {
        const start = new Date(s.hour);
        if (Number.isNaN(start.getTime())) return horaire(s);
        if (s.gone.size === 0 && parisParts(start).hour === 17) {
          s.gone.add(s.hour);
          return horaire(s, fr.formulaire.vientDEtrePris);
        }
        const { names, cents } = choice(s);
        return finish(
          String(
            confirmationScreen({ kind: 'cree', barberName: barberOf(s.barberId).name, start, serviceName: names.join(' + '), priceCents: cents, salonName: SALON, address: null }).content.body,
          ),
        );
      }
      case 'attente':
        return finish(fr.attenteNotee(s.waitDay, fr.plages.a, barberOf(s.barberId).name));
      default:
        return reserver(s);
    }
  }

  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024 });
  app.get(ESSAI_PATH, async () => 'ok');
  registerFlowEndpoint(app, {
    path: ESSAI_PATH,
    privateKey: opts.privateKey,
    appSecret: opts.appSecret,
    answer,
    expiredMessage: fr.formulaire.expire,
    onMesure: opts.onMesure,
    onClientError: opts.onClientError,
  });

  return {
    app,
    newToken(onDone) {
      const token = randomBytes(24).toString('base64url');
      sessions.set(token, {
        expiresAt: now().getTime() + TOKEN_TTL_MS,
        used: false,
        barberId: BARBERS[0]!.id,
        serviceId: '',
        supplementIds: [],
        day: '',
        hour: '',
        waitDay: '',
        allDays: false,
        allHours: false,
        gone: new Set(),
        onDone,
      });
      return token;
    },
  };
}
