CREATE TYPE "public"."appointment_source" AS ENUM('bot', 'liste_attente', 'report_collegue', 'barber');--> statement-breakpoint
CREATE TYPE "public"."appointment_status" AS ENUM('en_attente_oui', 'confirme', 'non_confirme', 'annule', 'honore', 'lapin');--> statement-breakpoint
CREATE TYPE "public"."barber_status" AS ENUM('salarie', 'apprenti', 'loueur');--> statement-breakpoint
CREATE TYPE "public"."cancelled_by" AS ENUM('client', 'barber', 'systeme');--> statement-breakpoint
CREATE TYPE "public"."client_late_decision" AS ENUM('je_le_prends', 'apres_le_suivant', 'reprend_rdv');--> statement-breakpoint
CREATE TYPE "public"."delay_event_kind" AS ENUM('plus_10', 'plus_20', 'moins_10', 'a_l_heure');--> statement-breakpoint
CREATE TYPE "public"."inbound_kind" AS ENUM('message', 'status');--> statement-breakpoint
CREATE TYPE "public"."message_category" AS ENUM('service', 'utility', 'marketing');--> statement-breakpoint
CREATE TYPE "public"."outbound_status" AS ENUM('en_cours', 'sent', 'delivered', 'read', 'failed');--> statement-breakpoint
CREATE TYPE "public"."outbound_type" AS ENUM('text', 'buttons', 'list', 'template');--> statement-breakpoint
CREATE TYPE "public"."salon_mode" AS ENUM('salon', 'loueur', 'mixte');--> statement-breakpoint
CREATE TYPE "public"."time_block_kind" AS ENUM('bloque', 'jour_off', 'imprevu');--> statement-breakpoint
CREATE TYPE "public"."waitlist_status" AS ENUM('active', 'proposee', 'servie', 'expiree', 'annulee');--> statement-breakpoint
CREATE TYPE "public"."whatsapp_number_kind" AS ENUM('test', 'coexistence', 'sim_dediee');--> statement-breakpoint
CREATE TABLE "appointments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"barber_id" uuid NOT NULL,
	"client_id" uuid,
	"service_id" uuid,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"price_cents" integer DEFAULT 0 NOT NULL,
	"status" "appointment_status" DEFAULT 'en_attente_oui' NOT NULL,
	"source" "appointment_source" DEFAULT 'bot' NOT NULL,
	"confirmed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" "cancelled_by",
	"client_late_minutes" integer,
	"client_late_reported_at" timestamp with time zone,
	"client_late_decision" "client_late_decision",
	"client_late_decided_at" timestamp with time zone,
	"notified_shift_minutes" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appointments_range_ck" CHECK ("appointments"."starts_at" < "appointments"."ends_at"),
	CONSTRAINT "appointments_price_ck" CHECK ("appointments"."price_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "barber_delay_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"barber_delay_id" uuid NOT NULL,
	"kind" "delay_event_kind" NOT NULL,
	"cumulative_after" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "barber_delays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"barber_id" uuid NOT NULL,
	"day" date NOT NULL,
	"cumulative_minutes" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "barber_delays_barber_day_uq" UNIQUE("barber_id","day")
);
--> statement-breakpoint
CREATE TABLE "barbers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"first_name" text NOT NULL,
	"status" "barber_status" NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"personal_phone" text,
	"colleague_referral_enabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"whatsapp_number_id" uuid NOT NULL,
	"wa_id" text NOT NULL,
	"first_name" text,
	"honored_count" integer DEFAULT 0 NOT NULL,
	"late_cancel_count" integer DEFAULT 0 NOT NULL,
	"no_show_count" integer DEFAULT 0 NOT NULL,
	"rgpd_notice_sent_at" timestamp with time zone,
	"excluded" boolean DEFAULT false NOT NULL,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clients_number_wa_id_uq" UNIQUE("whatsapp_number_id","wa_id")
);
--> statement-breakpoint
CREATE TABLE "inbound_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_key" text NOT NULL,
	"kind" "inbound_kind" NOT NULL,
	"wamid" text NOT NULL,
	"phone_number_id" text NOT NULL,
	"whatsapp_number_id" uuid,
	"client_id" uuid,
	"detail" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"error" text,
	CONSTRAINT "inbound_events_event_key_unique" UNIQUE("event_key")
);
--> statement-breakpoint
CREATE TABLE "outbound_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"whatsapp_number_id" uuid NOT NULL,
	"client_id" uuid,
	"appointment_id" uuid,
	"category" "message_category" NOT NULL,
	"type" "outbound_type" NOT NULL,
	"message_key" text NOT NULL,
	"wamid" text,
	"status" "outbound_status" DEFAULT 'en_cours' NOT NULL,
	"error_code" text,
	"billable" boolean,
	"pricing_category" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status_updated_at" timestamp with time zone,
	CONSTRAINT "outbound_messages_wamid_unique" UNIQUE("wamid")
);
--> statement-breakpoint
CREATE TABLE "salons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"timezone" text DEFAULT 'Europe/Paris' NOT NULL,
	"mode" "salon_mode" DEFAULT 'salon' NOT NULL,
	"colleague_referral_enabled" boolean DEFAULT false NOT NULL,
	"remind_everyone" boolean DEFAULT false NOT NULL,
	"morning_confirmation_enabled" boolean DEFAULT false NOT NULL,
	"morning_confirmation_deadline" time DEFAULT '10:00' NOT NULL,
	"manager_first_name" text,
	"manager_phone" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "services" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"barber_id" uuid NOT NULL,
	"name" text NOT NULL,
	"duration_minutes" integer NOT NULL,
	"price_cents" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "services_duration_ck" CHECK ("services"."duration_minutes" > 0),
	CONSTRAINT "services_price_ck" CHECK ("services"."price_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "time_blocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"barber_id" uuid NOT NULL,
	"kind" time_block_kind NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "time_blocks_range_ck" CHECK ("time_blocks"."starts_at" < "time_blocks"."ends_at")
);
--> statement-breakpoint
CREATE TABLE "waitlist_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"salon_id" uuid NOT NULL,
	"barber_id" uuid,
	"service_id" uuid,
	"wanted_from" timestamp with time zone NOT NULL,
	"wanted_to" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"status" "waitlist_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "waitlist_range_ck" CHECK ("waitlist_entries"."wanted_from" < "waitlist_entries"."wanted_to")
);
--> statement-breakpoint
CREATE TABLE "walk_in_hours" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"weekday" smallint NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	CONSTRAINT "walk_in_hours_weekday_ck" CHECK ("walk_in_hours"."weekday" between 1 and 7),
	CONSTRAINT "walk_in_hours_range_ck" CHECK ("walk_in_hours"."start_time" < "walk_in_hours"."end_time")
);
--> statement-breakpoint
CREATE TABLE "whatsapp_numbers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone_number_id" text NOT NULL,
	"display_phone_number" text NOT NULL,
	"waba_id" text,
	"barber_id" uuid,
	"salon_id" uuid,
	"kind" "whatsapp_number_kind" NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_numbers_phone_number_id_unique" UNIQUE("phone_number_id"),
	CONSTRAINT "whatsapp_numbers_owner_ck" CHECK (num_nonnulls("whatsapp_numbers"."barber_id", "whatsapp_numbers"."salon_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "working_hours" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"barber_id" uuid NOT NULL,
	"weekday" smallint NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	CONSTRAINT "working_hours_weekday_ck" CHECK ("working_hours"."weekday" between 1 and 7),
	CONSTRAINT "working_hours_range_ck" CHECK ("working_hours"."start_time" < "working_hours"."end_time")
);
--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_barber_id_barbers_id_fk" FOREIGN KEY ("barber_id") REFERENCES "public"."barbers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "barber_delay_events" ADD CONSTRAINT "barber_delay_events_barber_delay_id_barber_delays_id_fk" FOREIGN KEY ("barber_delay_id") REFERENCES "public"."barber_delays"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "barber_delays" ADD CONSTRAINT "barber_delays_barber_id_barbers_id_fk" FOREIGN KEY ("barber_id") REFERENCES "public"."barbers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "barbers" ADD CONSTRAINT "barbers_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_whatsapp_number_id_whatsapp_numbers_id_fk" FOREIGN KEY ("whatsapp_number_id") REFERENCES "public"."whatsapp_numbers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_events" ADD CONSTRAINT "inbound_events_whatsapp_number_id_whatsapp_numbers_id_fk" FOREIGN KEY ("whatsapp_number_id") REFERENCES "public"."whatsapp_numbers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_events" ADD CONSTRAINT "inbound_events_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_whatsapp_number_id_whatsapp_numbers_id_fk" FOREIGN KEY ("whatsapp_number_id") REFERENCES "public"."whatsapp_numbers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "services" ADD CONSTRAINT "services_barber_id_barbers_id_fk" FOREIGN KEY ("barber_id") REFERENCES "public"."barbers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_blocks" ADD CONSTRAINT "time_blocks_barber_id_barbers_id_fk" FOREIGN KEY ("barber_id") REFERENCES "public"."barbers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_barber_id_barbers_id_fk" FOREIGN KEY ("barber_id") REFERENCES "public"."barbers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "walk_in_hours" ADD CONSTRAINT "walk_in_hours_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_numbers" ADD CONSTRAINT "whatsapp_numbers_barber_id_barbers_id_fk" FOREIGN KEY ("barber_id") REFERENCES "public"."barbers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_numbers" ADD CONSTRAINT "whatsapp_numbers_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "working_hours" ADD CONSTRAINT "working_hours_barber_id_barbers_id_fk" FOREIGN KEY ("barber_id") REFERENCES "public"."barbers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "appointments_barber_start_idx" ON "appointments" USING btree ("barber_id","starts_at");--> statement-breakpoint
CREATE INDEX "appointments_client_idx" ON "appointments" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "barber_delay_events_delay_idx" ON "barber_delay_events" USING btree ("barber_delay_id");--> statement-breakpoint
CREATE INDEX "barbers_salon_idx" ON "barbers" USING btree ("salon_id");--> statement-breakpoint
CREATE INDEX "inbound_wamid_idx" ON "inbound_events" USING btree ("wamid");--> statement-breakpoint
CREATE INDEX "outbound_number_created_idx" ON "outbound_messages" USING btree ("whatsapp_number_id","created_at");--> statement-breakpoint
CREATE INDEX "outbound_appointment_idx" ON "outbound_messages" USING btree ("appointment_id");--> statement-breakpoint
CREATE INDEX "services_barber_idx" ON "services" USING btree ("barber_id");--> statement-breakpoint
CREATE INDEX "time_blocks_barber_idx" ON "time_blocks" USING btree ("barber_id","starts_at");--> statement-breakpoint
CREATE INDEX "waitlist_lookup_idx" ON "waitlist_entries" USING btree ("salon_id","status","wanted_from");--> statement-breakpoint
CREATE INDEX "walk_in_hours_salon_idx" ON "walk_in_hours" USING btree ("salon_id");--> statement-breakpoint
CREATE INDEX "working_hours_barber_idx" ON "working_hours" USING btree ("barber_id","weekday");