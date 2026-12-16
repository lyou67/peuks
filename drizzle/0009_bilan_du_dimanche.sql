CREATE TABLE "manager_windows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"whatsapp_number_id" uuid NOT NULL,
	"salon_id" uuid NOT NULL,
	"last_inbound_at" timestamp with time zone NOT NULL,
	CONSTRAINT "manager_windows_number_salon_uq" UNIQUE("whatsapp_number_id","salon_id")
);
--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "no_show_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "salons" ADD COLUMN "summary_time" time DEFAULT '20:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "manager_windows" ADD CONSTRAINT "manager_windows_whatsapp_number_id_whatsapp_numbers_id_fk" FOREIGN KEY ("whatsapp_number_id") REFERENCES "public"."whatsapp_numbers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_windows" ADD CONSTRAINT "manager_windows_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salons" ADD CONSTRAINT "salons_summary_time_ck" CHECK ("salons"."summary_time" between '20:00' and '23:30');--> statement-breakpoint
-- Ajouté à la main : RLS activé sans aucune règle (l'API REST publique de Supabase ne peut rien lire).
ALTER TABLE "manager_windows" ENABLE ROW LEVEL SECURITY;
