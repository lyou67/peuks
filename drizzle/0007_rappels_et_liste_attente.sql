CREATE TYPE "public"."waitlist_offer_status" AS ENUM('envoyee', 'prise', 'perdue', 'expiree', 'non_envoyee');--> statement-breakpoint
CREATE TABLE "waitlist_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"barber_id" uuid NOT NULL,
	"freed_slot_key" text NOT NULL,
	"slot_starts_at" timestamp with time zone NOT NULL,
	"wave" smallint DEFAULT 1 NOT NULL,
	"status" "waitlist_offer_status" DEFAULT 'envoyee' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "waitlist_offers_client_slot_uq" UNIQUE("client_id","freed_slot_key"),
	CONSTRAINT "waitlist_offers_wave_ck" CHECK ("waitlist_offers"."wave" in (1, 2))
);
--> statement-breakpoint
ALTER TABLE "salons" ADD COLUMN "morning_message_time" time DEFAULT '08:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "salons" ADD COLUMN "reminder_time" time DEFAULT '18:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "waitlist_offers" ADD CONSTRAINT "waitlist_offers_entry_id_waitlist_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."waitlist_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_offers" ADD CONSTRAINT "waitlist_offers_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_offers" ADD CONSTRAINT "waitlist_offers_barber_id_barbers_id_fk" FOREIGN KEY ("barber_id") REFERENCES "public"."barbers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "waitlist_offers_slot_idx" ON "waitlist_offers" USING btree ("freed_slot_key");--> statement-breakpoint
CREATE INDEX "waitlist_offers_status_idx" ON "waitlist_offers" USING btree ("status","expires_at");--> statement-breakpoint
-- Ajouté à la main : RLS activé sans aucune règle (l'API REST publique de Supabase ne peut rien lire).
ALTER TABLE "waitlist_offers" ENABLE ROW LEVEL SECURITY;
