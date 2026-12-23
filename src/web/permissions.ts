/**
 * Qui peut faire quoi sur l'écran barber (CLAUDE.md §5). Fonctions pures, testées une par une.
 *
 * Règle juridique : en mode loueur, le gérant ne doit JAMAIS pouvoir voir ni modifier l'agenda,
 * les horaires ou les prix d'un loueur (risque de requalification en salariat). Il ne voit que
 * l'occupation de son fauteuil. Il ne peut pas non plus créer de lien d'accès pour un loueur
 * (sinon il pourrait ouvrir son agenda) : c'est Memolyou qui le fait (`npm run access:link`).
 *
 * Salarié / apprenti : horaires, prestations, prix et réglages sont fixés par le gérant ; le
 * barber gère sa journée (retards, blocages, imprévu, venu / lapin).
 */
import type { Principal } from './access.js';

export interface TargetBarber {
  id: string;
  salonId: string;
  status: 'salarie' | 'apprenti' | 'loueur';
}

const isSelf = (p: Principal, b: TargetBarber) => p.role === 'barber' && p.barberId === b.id;
const isManagerOfEmployee = (p: Principal, b: TargetBarber) =>
  p.role === 'gerant' && p.salonId === b.salonId && b.status !== 'loueur';

/** Planning du jour, noms des clients, RDV. */
export const canViewAgenda = (p: Principal, b: TargetBarber) => isSelf(p, b) || isManagerOfEmployee(p, b);

/** Gestion de la journée : retards, blocages, imprévu, venu / lapin. */
export const canOperateDay = canViewAgenda;

/**
 * « Imprévu » : annule les RDV d'une plage et écrit aux clients. Le barber lui-même, ou le gérant
 * pour un salarié. Sur l'agenda d'un loueur : LE LOUEUR SEUL, jamais le gérant (§5). Fonction à
 * part de `canOperateDay` : élargir un jour les droits du gérant ne doit pas ouvrir celui-ci.
 */
export const canDeclareImprevu = (p: Principal, b: TargetBarber) =>
  b.status === 'loueur' ? isSelf(p, b) : isSelf(p, b) || isManagerOfEmployee(p, b);

/** Horaires (pauses comprises), prestations et prix, écart entre créneaux, délai minimum. */
export const canEditSchedule = (p: Principal, b: TargetBarber) =>
  (isSelf(p, b) && b.status === 'loueur') || isManagerOfEmployee(p, b);

/** Fiche propre du loueur (tarifs, paiement, âge, retard) : lui seul. */
export const canEditRenterProfile = (p: Principal, b: TargetBarber) => isSelf(p, b) && b.status === 'loueur';

/**
 * « Envoyer mes clients complets » / « recevoir les clients d'un collègue » d'un loueur : lui seul.
 * Le gérant ne peut jamais l'activer à sa place (§5). Pour les salariés, c'est le réglage du salon.
 */
export const canEditRenterReferral = (p: Principal, b: TargetBarber) => isSelf(p, b) && b.status === 'loueur';

/** Taux d'occupation du fauteuil (sans nom de client, sans prix). */
export const canViewOccupancy = (p: Principal, b: TargetBarber) =>
  isSelf(p, b) || (p.role === 'gerant' && p.salonId === b.salonId);

/** Couper / recréer le lien d'accès d'un barber depuis l'écran du gérant. */
export const canManageLinks = (p: Principal, b: TargetBarber) => isManagerOfEmployee(p, b);

/** Fiche du salon, lien d'avis Google, PS avis. */
export const canEditSalon = (p: Principal, salonId: string) => p.role === 'gerant' && p.salonId === salonId;
