ALTER TABLE "barbers" DROP CONSTRAINT "barbers_child_min_age_ck";--> statement-breakpoint
ALTER TABLE "salons" DROP CONSTRAINT "salons_child_min_age_ck";--> statement-breakpoint
ALTER TABLE "barbers" DROP COLUMN "child_min_age";--> statement-breakpoint
ALTER TABLE "salons" DROP COLUMN "child_min_age";