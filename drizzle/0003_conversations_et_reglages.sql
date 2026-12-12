CREATE TYPE "public"."conversation_intent" AS ENUM('reserver', 'modifier', 'annuler');--> statement-breakpoint
CREATE TYPE "public"."conversation_step" AS ENUM('aucune', 'menu', 'prestation', 'jour', 'creneau', 'recap', 'choix_rdv', 'confirmation_annulation', 'validation');--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"step" "conversation_step" DEFAULT 'aucune' NOT NULL,
	"intent" "conversation_intent",
	"service_id" uuid,
	"day" date,
	"page" integer DEFAULT 0 NOT NULL,
	"slot_starts_at" timestamp with time zone,
	"appointment_id" uuid,
	"pending_token" text,
	"done_token" text,
	"nudged" boolean DEFAULT false NOT NULL,
	"bot_messages" integer DEFAULT 0 NOT NULL,
	"flow_started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_inbound_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversations_client_id_unique" UNIQUE("client_id")
);
--> statement-breakpoint
ALTER TABLE "barbers" ADD COLUMN "slot_step_minutes" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "barbers" ADD COLUMN "min_booking_notice_minutes" integer DEFAULT 60 NOT NULL;--> statement-breakpoint
ALTER TABLE "salons" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "barbers" ADD CONSTRAINT "barbers_slot_step_ck" CHECK ("barbers"."slot_step_minutes" between 5 and 240);--> statement-breakpoint
ALTER TABLE "barbers" ADD CONSTRAINT "barbers_min_notice_ck" CHECK ("barbers"."min_booking_notice_minutes" between 0 and 10080);--> statement-breakpoint
-- Ajouté à la main : RLS activé sans aucune règle (l'API REST publique de Supabase ne peut rien lire).
ALTER TABLE "conversations" ENABLE ROW LEVEL SECURITY;
