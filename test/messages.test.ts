/**
 * Les textes de fr.ts doivent rester sous les limites de Meta, même dans le pire cas
 * (premier message avec phrase RGPD + prénom de barber très long).
 */
import { describe, expect, it } from 'vitest';
import { fr, MENU_BUTTONS, texteAccueil } from '../src/messages/fr.js';
import { LIMITS } from '../src/whatsapp/limits.js';
import { buildPayload } from '../src/whatsapp/payloads.js';

const NOM_TRES_LONG = 'Salon des Barbiers Associés de la Porte de Montreuil'; // 52 caractères

describe('textes envoyés aux clients (fr.ts)', () => {
  it('le premier message (accueil + RGPD) tient largement sous 1024 caractères', () => {
    const texte = texteAccueil(NOM_TRES_LONG, true);
    expect(texte.length).toBeLessThan(LIMITS.buttons.body);
    // Garde-fou : on veut un message COURT (moins d'un quart de la limite).
    expect(texte.length).toBeLessThan(256);
    expect(() =>
      buildPayload('33600000001', { type: 'buttons', body: texte, buttons: [...MENU_BUTTONS] }),
    ).not.toThrow();
  });

  it('la phrase RGPD reste courte (≤ 120 caractères)', () => {
    expect(fr.infoRgpd.length).toBeLessThanOrEqual(120);
  });

  it('les boutons du menu respectent 20 caractères et 3 boutons maximum', () => {
    expect(MENU_BUTTONS.length).toBeLessThanOrEqual(LIMITS.buttons.maxButtons);
    for (const b of MENU_BUTTONS) expect(b.title.length).toBeLessThanOrEqual(LIMITS.buttons.buttonTitle);
  });

  it('la réponse provisoire au clic est bien formulée', () => {
    expect(fr.fonctionBientot('Réserver')).toBe('Bien reçu : Réserver — cette fonction arrive bientôt');
  });
});
