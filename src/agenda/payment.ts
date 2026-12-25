/** Moyens de paiement d'une fiche : ceux-là et aucun autre (la base le vérifie aussi). */
export const PAYMENT_METHODS = ['CB', 'Espèces'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** Nom de la case à cocher de chacun dans les formulaires. */
export const PAYMENT_FIELDS: Record<PaymentMethod, string> = { CB: 'cb', Espèces: 'especes' };

/** Texte enregistré et montré aux clients : « CB », « Espèces », « CB, Espèces », ou null. */
export function paymentText(chosen: readonly PaymentMethod[]): string | null {
  return PAYMENT_METHODS.filter((m) => chosen.includes(m)).join(', ') || null;
}
