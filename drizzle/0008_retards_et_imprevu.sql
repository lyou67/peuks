ALTER TABLE "appointments" ADD COLUMN "pass_after_appointment_id" uuid;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "imprevu_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "public_token" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "barber_delay_events" ADD COLUMN "from_checkin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "barber_delays" ADD COLUMN "anchor_appointment_id" uuid;--> statement-breakpoint
ALTER TABLE "barber_delays" ADD COLUMN "anchor_starts_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "barber_delays" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "barbers" ADD COLUMN "delay_check_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "barbers" ADD COLUMN "delay_check_days" smallint[] DEFAULT '{5,6}'::smallint[] NOT NULL;--> statement-breakpoint
ALTER TABLE "barbers" ADD COLUMN "delay_check_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "barbers" ADD COLUMN "delay_check_answered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "late_rebook_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_pass_after_appointment_id_appointments_id_fk" FOREIGN KEY ("pass_after_appointment_id") REFERENCES "public"."appointments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "barber_delays" ADD CONSTRAINT "barber_delays_anchor_appointment_id_appointments_id_fk" FOREIGN KEY ("anchor_appointment_id") REFERENCES "public"."appointments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_public_token_unique" UNIQUE("public_token");