/**
 * Boutons cliqués par un barber depuis son WhatsApp perso (le seul endroit où le bot l'écoute).
 * L'expéditeur a déjà été reconnu par son numéro perso : chaque action revérifie que c'est bien
 * SON agenda.
 */
import type { HandlerDeps } from './handle-event.js';
import { handleCheckinButton } from '../delays/checkin.js';

export async function handleBarberButton(
  deps: HandlerDeps,
  opts: { barberId: string; number: { id: string; phoneNumberId: string }; waId: string; buttonId: string; wamid: string },
): Promise<void> {
  const now = deps.now?.() ?? new Date();
  const id = opts.buttonId;
  if (id.startsWith('vr:')) {
    const ok = await handleCheckinButton(deps.db, { barberId: opts.barberId, id, now, ...(deps.policy ? { policy: deps.policy } : {}) });
    deps.log.info({ applied: ok }, "Réponse du barber à « T'es à l'heure ? »");
    return;
  }
  deps.log.info('Bouton de barber inconnu : ignoré');
}
