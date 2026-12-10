-- Migration écrite à la main : ce que Drizzle ne sait pas générer.

-- 1) Extension btree_gist : permet de mélanger « = » (même barber) et « && » (périodes qui se
--    chevauchent) dans une même contrainte d'exclusion. Installée dans le schéma « extensions »
--    (recommandation Supabase : pas d'extension dans « public »).
CREATE SCHEMA IF NOT EXISTS extensions;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;
--> statement-breakpoint

-- 2) Anti double réservation : impossible d'avoir deux RDV actifs qui se chevauchent pour le
--    même barber, même si deux clients cliquent au même moment. C'est Postgres qui refuse,
--    pas seulement le code. La période est [début, fin) : un RDV 14h-14h30 et un RDV
--    14h30-15h ne se chevauchent pas.
--    RDV « actifs » = confirme, non_confirme, honore. Un RDV en_attente_oui ne bloque rien.
ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_no_overlap"
  EXCLUDE USING gist (
    "barber_id" WITH =,
    tstzrange("starts_at", "ends_at", '[)') WITH &&
  )
  WHERE ("status" IN ('confirme', 'non_confirme', 'honore'));
--> statement-breakpoint

-- 3) RLS (Row Level Security) activé sur toutes les tables, SANS aucune règle d'accès :
--    l'API REST publique de Supabase (rôles anon / authenticated) ne peut plus rien lire ni
--    écrire. Notre serveur se connecte en direct avec le rôle propriétaire des tables, qui
--    n'est pas concerné par le RLS. Toute nouvelle table devra aussi l'activer
--    (un test le vérifie).
ALTER TABLE "salons" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "walk_in_hours" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "barbers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "whatsapp_numbers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "services" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "working_hours" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "time_blocks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "clients" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "appointments" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "waitlist_entries" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "barber_delays" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "barber_delay_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "outbound_messages" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "inbound_events" ENABLE ROW LEVEL SECURITY;
