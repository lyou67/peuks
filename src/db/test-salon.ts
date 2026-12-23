/**
 * « Salon de test » : Yanis en gérant qui coupe, Karim en salarié (`npm run salon:test-acces`).
 * `planTestSalon` ne fait que LIRE et dit ce qui changerait ; `apply()` écrit.
 */
import { and, eq, ilike, isNull } from 'drizzle-orm';
import { linkManagerBarber, setBarberStatus } from '../agenda/staff.js';
import type { Db } from './client.js';
import { accessLinks, barbers, salons, services, whatsappNumbers, workingHours } from './schema.js';

export interface Plan {
  changes: string[];
  notes: string[];
  apply(): Promise<void>;
}

export async function planTestSalon(db: Db, opts: { salonName?: string; now: Date }): Promise<Plan> {
  const name = opts.salonName ?? 'Salon de test';
  const found = await db.select().from(salons).where(ilike(salons.name, name));
  if (found.length !== 1) throw new Error(`Salon « ${name} » : ${found.length} trouvé(s).`);
  const salon = found[0]!;
  const team = await db.select().from(barbers).where(eq(barbers.salonId, salon.id));
  const only = (firstName: string) => {
    const rows = team.filter((b) => b.firstName.toLowerCase() === firstName.toLowerCase());
    if (rows.length > 1) throw new Error(`Plusieurs « ${firstName} » dans ${name}.`);
    return rows[0];
  };
  const karim = only('Karim');
  if (!karim) throw new Error(`Pas de Karim dans « ${name} ».`);
  const yanis = only('Yanis');

  const changes: string[] = [];
  const notes: string[] = [];

  if (karim.status !== 'salarie') changes.push(`Karim : ${karim.status} → salarié.`);
  if (!karim.active) changes.push('Karim : réactivé.');

  if (!yanis) changes.push('Yanis : nouvelle fiche (salarié).');
  else {
    if (!yanis.active) changes.push('Yanis : fiche de démo réactivée (il coupe).');
    if (yanis.status !== 'salarie') changes.push(`Yanis : ${yanis.status} → salarié.`);
  }
  if (!yanis || salon.managerBarberId !== yanis.id) changes.push('Salon : le gérant est relié à la fiche de Yanis.');
  if (salon.managerFirstName !== 'Yanis') changes.push(`Salon : prénom du gérant ${salon.managerFirstName ?? '(vide)'} → Yanis.`);

  const count = async (barberId: string) => ({
    services: (await db.select({ id: services.id }).from(services).where(eq(services.barberId, barberId))).length,
    hours: (await db.select({ id: workingHours.id }).from(workingHours).where(eq(workingHours.barberId, barberId))).length,
  });
  const mine = yanis ? await count(yanis.id) : { services: 0, hours: 0 };
  const theirs = await count(karim.id);
  const copyServices = mine.services === 0 && theirs.services > 0;
  const copyHours = mine.hours === 0 && theirs.hours > 0;
  if (copyServices) changes.push(`Yanis : ${theirs.services} prestation(s) copiée(s) de Karim.`);
  if (copyHours) changes.push(`Yanis : horaires copiés de Karim (${theirs.hours} plage(s)).`);

  if (yanis) {
    const links = await db
      .select({ id: accessLinks.id })
      .from(accessLinks)
      .where(and(eq(accessLinks.barberId, yanis.id), isNull(accessLinks.revokedAt)));
    if (links.length > 0) changes.push(`Yanis : ${links.length} lien(s) « barber » coupé(s) (il a celui du gérant).`);
  }
  // Le numéro inventé de la démo ne doit pas rester branché sur la fiche du gérant.
  const demoNumbers = yanis
    ? await db
        .select({ id: whatsappNumbers.id })
        .from(whatsappNumbers)
        .where(and(eq(whatsappNumbers.barberId, yanis.id), eq(whatsappNumbers.phoneNumberId, 'SIMU-COLLEGUE'), eq(whatsappNumbers.active, true)))
    : [];
  if (demoNumbers.length > 0) changes.push('Yanis : le numéro inventé de la démo est désactivé.');

  if (salon.managerPhone && salon.managerPhone === karim.personalPhone) {
    notes.push('Le numéro du gérant (bilan) est aussi le numéro perso de Karim : ni l’un ni l’autre n’est modifié. À corriger dans l’app si besoin.');
  } else if (salon.managerPhone && yanis?.personalPhone !== salon.managerPhone) {
    notes.push('Le numéro du gérant (bilan) est reporté sur la fiche de Yanis, s’il n’a pas déjà un numéro à lui.');
  }
  notes.push('Le lien actuel du gérant ne change pas : il ouvrira désormais aussi « Mon planning » (celui de Yanis).');
  notes.push('Inchangés : le numéro WhatsApp Peuks, les clients, les RDV, la fiche du salon, le report entre barbers.');
  if (!salon.colleagueReferralEnabled) notes.push('Report coupé : sur le numéro de Karim, les clients ne voient pas Yanis.');

  return {
    changes,
    notes,
    async apply() {
      let yanisId = yanis?.id;
      if (!yanisId) {
        const [created] = await db.insert(barbers).values({ salonId: salon.id, firstName: 'Yanis', status: 'salarie' }).returning();
        yanisId = created!.id;
      }
      if (karim.status !== 'salarie') await setBarberStatus(db, { barberId: karim.id, status: 'salarie', now: opts.now });
      if (!karim.active) await db.update(barbers).set({ active: true }).where(eq(barbers.id, karim.id));
      if (yanis && yanis.status !== 'salarie') await setBarberStatus(db, { barberId: yanisId, status: 'salarie', now: opts.now });
      if (copyServices) {
        const rows = await db.select().from(services).where(eq(services.barberId, karim.id));
        await db.insert(services).values(
          rows.map((s) => ({
            barberId: yanisId,
            name: s.name,
            durationMinutes: s.durationMinutes,
            priceCents: s.priceCents,
            active: s.active,
            sortOrder: s.sortOrder,
          })),
        );
      }
      if (copyHours) {
        const rows = await db.select().from(workingHours).where(eq(workingHours.barberId, karim.id));
        await db
          .insert(workingHours)
          .values(rows.map((h) => ({ barberId: yanisId, weekday: h.weekday, startTime: h.startTime, endTime: h.endTime })));
      }
      for (const n of demoNumbers) await db.update(whatsappNumbers).set({ active: false }).where(eq(whatsappNumbers.id, n.id));
      await linkManagerBarber(db, { salonId: salon.id, barberId: yanisId, now: opts.now });
    },
  };
}
