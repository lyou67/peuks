CREATE TYPE "public"."access_role" AS ENUM('barber', 'gerant');--> statement-breakpoint
CREATE TABLE "access_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"barber_id" uuid,
	"role" "access_role" NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "access_links_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "access_links_role_ck" CHECK (("access_links"."role" = 'barber' and "access_links"."barber_id" is not null) or ("access_links"."role" = 'gerant' and "access_links"."barber_id" is null))
);
--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "imprevu_notified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "barbers" ADD COLUMN "payment_methods" text;--> statement-breakpoint
ALTER TABLE "barbers" ADD COLUMN "displayed_prices" text;--> statement-breakpoint
ALTER TABLE "barbers" ADD COLUMN "child_min_age" smallint;--> statement-breakpoint
ALTER TABLE "barbers" ADD COLUMN "late_policy" text;--> statement-breakpoint
ALTER TABLE "access_links" ADD CONSTRAINT "access_links_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_links" ADD CONSTRAINT "access_links_barber_id_barbers_id_fk" FOREIGN KEY ("barber_id") REFERENCES "public"."barbers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_links_salon_idx" ON "access_links" USING btree ("salon_id");--> statement-breakpoint
ALTER TABLE "barbers" ADD CONSTRAINT "barbers_payment_methods_len_ck" CHECK (char_length("barbers"."payment_methods") <= 120);--> statement-breakpoint
ALTER TABLE "barbers" ADD CONSTRAINT "barbers_displayed_prices_len_ck" CHECK (char_length("barbers"."displayed_prices") <= 300);--> statement-breakpoint
ALTER TABLE "barbers" ADD CONSTRAINT "barbers_child_min_age_ck" CHECK ("barbers"."child_min_age" between 1 and 17);--> statement-breakpoint
ALTER TABLE "barbers" ADD CONSTRAINT "barbers_late_policy_len_ck" CHECK (char_length("barbers"."late_policy") <= 200);--> statement-breakpoint
-- Ajouté à la main : RLS activé sans aucune règle (l'API REST publique de Supabase ne peut rien lire).
ALTER TABLE "access_links" ENABLE ROW LEVEL SECURITY;
