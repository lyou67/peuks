/**
 * Accès à l'écran barber : liens secrets personnels et sessions.
 *
 * - Un lien = https://…/b/<code>. Le code (32 octets aléatoires) n'est montré qu'une fois, à la
 *   création ; la base ne garde que son empreinte SHA-256.
 * - Ouvrir le lien pose un cookie de session signé (HMAC, SESSION_SECRET) valable 30 jours.
 * - À chaque page, on revérifie en base que le lien n'est pas coupé : couper un lien ferme
 *   aussitôt toutes les sessions ouvertes avec lui (téléphone perdu, lien transféré).
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { accessLinks, barbers, salons } from '../db/schema.js';

export const SESSION_DAYS = 30;
export const SESSION_COOKIE = 'fade_session';

export type Role = 'barber' | 'gerant';

/** Qui est connecté. `barberId` est vide pour le gérant. */
export interface Principal {
  linkId: string;
  role: Role;
  salonId: string;
  barberId: string | null;
  /** Gérant : sa fiche de barber reliée (même salon, jamais un loueur), qu'elle soit active ou non. */
  managerBarberId: string | null;
  /** Gérant : sa fiche est active, il coupe aussi (« Mon planning »). */
  cuts: boolean;
}

/** La fiche de barber de la personne connectée, ou null (gérant qui ne coupe pas). */
export const ownBarberId = (p: Principal): string | null => (p.role === 'barber' ? p.barberId : p.cuts ? p.managerBarberId : null);

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Code secret d'un lien : 43 caractères utilisables tels quels dans une URL. */
export const newToken = () => randomBytes(32).toString('base64url');

/** Lien prêt à envoyer, à partir de l'adresse publique du serveur. */
export const linkUrl = (publicBaseUrl: string, token: string) => `${publicBaseUrl.replace(/\/+$/, '')}/b/${token}`;

/**
 * Crée un lien pour un barber (rôle « barber ») ou pour le gérant d'un salon (rôle « gerant »).
 * Avec `revokeOthers`, les anciens liens de la même personne sont coupés dans la même transaction :
 * c'est le bouton « Nouveau lien » (l'ancien ne marche plus).
 */
export async function createAccessLink(
  db: Db,
  opts: { role: Role; salonId: string; barberId?: string | null; revokeOthers?: boolean },
): Promise<{ id: string; token: string }> {
  const barberId = opts.role === 'barber' ? (opts.barberId ?? null) : null;
  if (opts.role === 'barber' && !barberId) throw new Error('Un lien barber doit viser un barber');
  if (barberId) {
    const [b] = await db.select({ salonId: barbers.salonId }).from(barbers).where(eq(barbers.id, barberId));
    if (!b || b.salonId !== opts.salonId) throw new Error('Ce barber n’est pas dans ce salon');
    const [managed] = await db.select({ id: salons.id }).from(salons).where(eq(salons.managerBarberId, barberId));
    if (managed) throw new Error('C’est la fiche du gérant : il a un seul lien, celui du gérant');
  }
  const token = newToken();
  const id = await db.transaction(async (tx) => {
    if (opts.revokeOthers) {
      await tx
        .update(accessLinks)
        .set({ revokedAt: sql`now()` })
        .where(and(sameHolder(opts.role, opts.salonId, barberId), isNull(accessLinks.revokedAt)));
    }
    const [row] = await tx
      .insert(accessLinks)
      .values({ role: opts.role, salonId: opts.salonId, barberId, tokenHash: hashToken(token) })
      .returning({ id: accessLinks.id });
    if (!row) throw new Error('Création du lien impossible');
    return row.id;
  });
  return { id, token };
}

function sameHolder(role: Role, salonId: string, barberId: string | null) {
  return role === 'barber' && barberId
    ? and(eq(accessLinks.role, 'barber'), eq(accessLinks.barberId, barberId))
    : and(eq(accessLinks.role, 'gerant'), eq(accessLinks.salonId, salonId));
}

/** Coupe tous les liens encore actifs d'un barber (ou du gérant). Renvoie le nombre de liens coupés. */
export async function revokeLinks(db: Db, opts: { role: Role; salonId: string; barberId?: string | null }): Promise<number> {
  const rows = await db
    .update(accessLinks)
    .set({ revokedAt: sql`now()` })
    .where(and(sameHolder(opts.role, opts.salonId, opts.barberId ?? null), isNull(accessLinks.revokedAt)))
    .returning({ id: accessLinks.id });
  return rows.length;
}

/** Lien actif correspondant à ce code, ou null (code inconnu ou lien coupé). */
export async function findActiveLinkByToken(db: Db, token: string): Promise<Principal | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  return findActiveLink(db, eq(accessLinks.tokenHash, hashToken(token)));
}

export async function findActiveLinkById(db: Db, linkId: string): Promise<Principal | null> {
  if (!/^[0-9a-f-]{36}$/i.test(linkId)) return null;
  return findActiveLink(db, eq(accessLinks.id, linkId));
}

async function findActiveLink(db: Db, where: ReturnType<typeof eq>): Promise<Principal | null> {
  const [row] = await db
    .select({ linkId: accessLinks.id, role: accessLinks.role, salonId: accessLinks.salonId, barberId: accessLinks.barberId })
    .from(accessLinks)
    .leftJoin(barbers, eq(barbers.id, accessLinks.barberId))
    // Un barber désactivé ne peut plus ouvrir son écran.
    .where(and(where, isNull(accessLinks.revokedAt), sql`(${accessLinks.barberId} is null or ${barbers.active})`));
  if (!row) return null;
  // Fiche du gérant : revérifiée à chaque page. Un loueur ou un barber d'un autre salon n'en est jamais une.
  const [managed] = await db
    .select({ salonId: salons.id, barberId: barbers.id, active: barbers.active })
    .from(salons)
    .innerJoin(barbers, and(eq(barbers.id, salons.managerBarberId), eq(barbers.salonId, salons.id), ne(barbers.status, 'loueur')))
    .where(row.role === 'gerant' ? eq(salons.id, row.salonId) : eq(salons.managerBarberId, row.barberId!));
  // La fiche du gérant n'a pas de lien « barber » à part : une personne, un lien.
  if (row.role === 'barber') return managed ? null : { ...row, managerBarberId: null, cuts: false };
  return { ...row, managerBarberId: managed?.barberId ?? null, cuts: managed?.active ?? false };
}

/** Note la dernière utilisation (affichée au gérant), au plus une fois toutes les 10 min. */
export async function touchLink(db: Db, linkId: string): Promise<void> {
  await db
    .update(accessLinks)
    .set({ lastUsedAt: sql`now()` })
    .where(
      and(
        eq(accessLinks.id, linkId),
        sql`(${accessLinks.lastUsedAt} is null or ${accessLinks.lastUsedAt} < now() - interval '10 minutes')`,
      ),
    );
}

// ---------------------------------------------------------------------------
// Cookie de session signé : « <linkId>.<expiration ms>.<signature> »
// ---------------------------------------------------------------------------

const sign = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest('base64url');

export function makeSessionValue(secret: string, linkId: string, now: Date): { value: string; maxAgeSeconds: number } {
  const maxAgeSeconds = SESSION_DAYS * 24 * 3600;
  const data = `${linkId}.${now.getTime() + maxAgeSeconds * 1000}`;
  return { value: `${data}.${sign(secret, data)}`, maxAgeSeconds };
}

/** Id du lien si le cookie est intact et pas expiré, sinon null. */
export function readSessionValue(secret: string, value: string | undefined, now: Date): string | null {
  if (!value) return null;
  const parts = value.split('.');
  if (parts.length !== 3) return null;
  const [linkId, expires, signature] = parts as [string, string, string];
  const expected = Buffer.from(sign(secret, `${linkId}.${expires}`));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  if (!/^\d+$/.test(expires) || Number(expires) <= now.getTime()) return null;
  return linkId;
}

/** Valeur d'un cookie dans l'en-tête Cookie. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}
