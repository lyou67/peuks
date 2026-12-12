ALTER TABLE "clients" ADD COLUMN "last_review_ps_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "salons" ADD COLUMN "access_info" text;--> statement-breakpoint
ALTER TABLE "salons" ADD COLUMN "payment_methods" text;--> statement-breakpoint
ALTER TABLE "salons" ADD COLUMN "displayed_prices" text;--> statement-breakpoint
ALTER TABLE "salons" ADD COLUMN "child_min_age" smallint;--> statement-breakpoint
ALTER TABLE "salons" ADD COLUMN "late_policy" text;--> statement-breakpoint
ALTER TABLE "salons" ADD COLUMN "google_review_url" text;--> statement-breakpoint
ALTER TABLE "salons" ADD COLUMN "review_ps_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "salons" ADD CONSTRAINT "salons_address_len_ck" CHECK (char_length("salons"."address") <= 150);--> statement-breakpoint
ALTER TABLE "salons" ADD CONSTRAINT "salons_access_info_len_ck" CHECK (char_length("salons"."access_info") <= 120);--> statement-breakpoint
ALTER TABLE "salons" ADD CONSTRAINT "salons_payment_methods_len_ck" CHECK (char_length("salons"."payment_methods") <= 120);--> statement-breakpoint
ALTER TABLE "salons" ADD CONSTRAINT "salons_displayed_prices_len_ck" CHECK (char_length("salons"."displayed_prices") <= 300);--> statement-breakpoint
ALTER TABLE "salons" ADD CONSTRAINT "salons_child_min_age_ck" CHECK ("salons"."child_min_age" between 1 and 17);--> statement-breakpoint
ALTER TABLE "salons" ADD CONSTRAINT "salons_late_policy_len_ck" CHECK (char_length("salons"."late_policy") <= 200);--> statement-breakpoint
ALTER TABLE "salons" ADD CONSTRAINT "salons_google_review_url_ck" CHECK ("salons"."google_review_url" ~ '^https://[^[:space:]]+$' and char_length("salons"."google_review_url") <= 300);