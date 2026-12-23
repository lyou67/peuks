ALTER TABLE "appointments" ADD COLUMN "manual_first_name" text;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "manual_phone" text;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "barber_change_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "barber_change_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "barber_change_notified_at" timestamp with time zone;