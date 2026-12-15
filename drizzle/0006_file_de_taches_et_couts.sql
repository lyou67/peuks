CREATE TYPE "public"."job_status" AS ENUM('a_faire', 'en_cours', 'fait', 'ignore', 'echec');--> statement-breakpoint
CREATE TYPE "public"."outbound_purpose" AS ENUM('conversation', 'rappel', 'confirmation_matin', 'alerte_retard', 'place_liberee', 'imprevu', 'barber');--> statement-breakpoint
CREATE TABLE "barber_windows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"whatsapp_number_id" uuid NOT NULL,
	"barber_id" uuid NOT NULL,
	"last_inbound_at" timestamp with time zone NOT NULL,
	CONSTRAINT "barber_windows_number_barber_uq" UNIQUE("whatsapp_number_id","barber_id")
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"run_at" timestamp with time zone NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "job_status" DEFAULT 'a_faire' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"last_error" text,
	"dedupe_key" text,
	"appointment_id" uuid,
	"appointment_starts_at" timestamp with time zone,
	"locked_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jobs_dedupe_key_unique" UNIQUE("dedupe_key"),
	CONSTRAINT "jobs_attempts_ck" CHECK ("jobs"."attempts" >= 0 and "jobs"."max_attempts" >= 1)
);
--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD COLUMN "pricing_type" text;--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD COLUMN "pricing_subtype" text;--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD COLUMN "purpose" "outbound_purpose" DEFAULT 'conversation' NOT NULL;--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD COLUMN "send_key" text;--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD COLUMN "barber_recipient_id" uuid;--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD COLUMN "freed_slot_key" text;--> statement-breakpoint
ALTER TABLE "barber_windows" ADD CONSTRAINT "barber_windows_whatsapp_number_id_whatsapp_numbers_id_fk" FOREIGN KEY ("whatsapp_number_id") REFERENCES "public"."whatsapp_numbers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "barber_windows" ADD CONSTRAINT "barber_windows_barber_id_barbers_id_fk" FOREIGN KEY ("barber_id") REFERENCES "public"."barbers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jobs_due_idx" ON "jobs" USING btree ("status","run_at");--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_barber_recipient_id_barbers_id_fk" FOREIGN KEY ("barber_recipient_id") REFERENCES "public"."barbers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outbound_freed_slot_idx" ON "outbound_messages" USING btree ("freed_slot_key");--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_send_key_unique" UNIQUE("send_key");--> statement-breakpoint
-- Ajouté à la main : RLS activé sans aucune règle (l'API REST publique de Supabase ne peut rien lire).
ALTER TABLE "jobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "barber_windows" ENABLE ROW LEVEL SECURITY;
