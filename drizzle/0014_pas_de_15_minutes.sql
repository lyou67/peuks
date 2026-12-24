ALTER TABLE "barbers" ALTER COLUMN "slot_step_minutes" SET DEFAULT 15;--> statement-breakpoint
-- 30 était l'ancienne valeur par défaut : ces barbers passent au nouveau pas. Les autres réglages restent.
UPDATE "barbers" SET "slot_step_minutes" = 15 WHERE "slot_step_minutes" = 30;
