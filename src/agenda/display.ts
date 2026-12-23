/**
 * Nom et numéro d'un client à montrer au barber, pour les requêtes qui joignent `appointments` et
 * `clients`. Le prénom saisi par le barber passe avant celui du profil WhatsApp ; un RDV ajouté à
 * la main et pas encore relié à une fiche n'a que le numéro saisi (s'il y en a un).
 */
import { sql } from 'drizzle-orm';
import { appointments, clients } from '../db/schema.js';

export const clientName = sql<string | null>`coalesce(${appointments.manualFirstName}, ${clients.firstName})`;
export const clientPhone = sql<string | null>`coalesce(${clients.waId}, ${appointments.manualPhone})`;
