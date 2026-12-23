/**
 * Qui peut envoyer un client chez qui (CLAUDE.md §4.1 et §5).
 *
 * - Mode salon (salarié, apprenti) : un seul interrupteur, celui du salon, réglé par le gérant.
 * - Mode loueur : chaque loueur règle lui-même « envoyer » ET « recevoir ». Le gérant ne peut
 *   jamais le faire à sa place.
 *
 * Le report de A vers B n'existe que si A envoie et B reçoit. Tout est coupé par défaut.
 */
export interface ReferralSettings {
  status: 'salarie' | 'apprenti' | 'loueur';
  /** barbers.colleague_referral_enabled (loueur seulement). */
  ownSend: boolean;
  /** barbers.colleague_receive_enabled (loueur seulement). */
  ownReceive: boolean;
  /** salons.colleague_referral_enabled (salariés et apprentis). */
  salon: boolean;
}

export const sendsReferral = (b: ReferralSettings) => (b.status === 'loueur' ? b.ownSend : b.salon);
export const receivesReferral = (b: ReferralSettings) => (b.status === 'loueur' ? b.ownReceive : b.salon);
export const canRefer = (from: ReferralSettings, to: ReferralSettings) => sendsReferral(from) && receivesReferral(to);
