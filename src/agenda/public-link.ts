/**
 * Lien secret de la page publique d'un RDV : https://…/r/<code>. Le code est la colonne
 * `appointments.public_token` (aléatoire, unique). Sans PUBLIC_BASE_URL, pas de lien.
 */
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { appointments } from '../db/schema.js';

export function publicUrl(baseUrl: string | null | undefined, token: string): string | null {
  return baseUrl ? `${baseUrl}/r/${token}` : null;
}

export async function publicUrlFor(db: Db, baseUrl: string | null | undefined, appointmentId: string): Promise<string | null> {
  if (!baseUrl) return null;
  const [row] = await db.select({ token: appointments.publicToken }).from(appointments).where(eq(appointments.id, appointmentId));
  return row ? publicUrl(baseUrl, row.token) : null;
}
