/**
 * TOUS les textes envoyés aux clients. Tutoiement, court, simple.
 * Modifie les textes ici : un test vérifie qu'ils restent sous les limites de Meta
 * (1024 caractères pour un message à boutons, 20 par bouton).
 */

/** Boutons du menu principal. L'id est ce que Meta nous renvoie quand le client clique. */
export const MENU_BUTTONS = [
  { id: 'menu_reserver', title: 'Réserver' },
  { id: 'menu_modifier', title: 'Modifier' },
  { id: 'menu_annuler', title: 'Annuler' },
] as const;

export const fr = {
  /** Message d'accueil avec les boutons [Réserver] [Modifier] [Annuler]. */
  menuAccueil(nom: string): string {
    return `Salut ! Ici le WhatsApp de ${nom} ✂️\nTu veux faire quoi ?`;
  },

  /**
   * Phrase d'information RGPD, ajoutée au PREMIER message envoyé à un nouveau client
   * (dans le même message que les boutons, pour ne pas payer un message de plus).
   */
  infoRgpd: 'ℹ️ On garde ton numéro et ton prénom juste pour tes RDV. Pour les effacer, demande-le à ton barber.',

  /** Réponse provisoire (étape 1) au clic sur un bouton. */
  fonctionBientot(bouton: string): string {
    return `Bien reçu : ${bouton} — cette fonction arrive bientôt`;
  },
} as const;

/** Assemble le message d'accueil, avec la phrase RGPD si c'est le premier message au client. */
export function texteAccueil(nom: string, avecInfoRgpd: boolean): string {
  return avecInfoRgpd ? `${fr.menuAccueil(nom)}\n\n${fr.infoRgpd}` : fr.menuAccueil(nom);
}
