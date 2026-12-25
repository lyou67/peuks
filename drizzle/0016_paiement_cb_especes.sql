-- Moyens de paiement : seulement CB et Espèces. Ce qui existe est converti, le reste est retiré.
ALTER TABLE "barbers" DROP CONSTRAINT "barbers_payment_methods_len_ck";--> statement-breakpoint
ALTER TABLE "salons" DROP CONSTRAINT "salons_payment_methods_len_ck";--> statement-breakpoint
UPDATE "salons" SET "payment_methods" = nullif(concat_ws(', ',
  CASE WHEN "payment_methods" ~* '(\mcb\M|carte)' THEN 'CB' END,
  CASE WHEN "payment_methods" ~* '(esp[eè]ce|liquide)' THEN 'Espèces' END), '')
WHERE "payment_methods" IS NOT NULL;--> statement-breakpoint
UPDATE "barbers" SET "payment_methods" = nullif(concat_ws(', ',
  CASE WHEN "payment_methods" ~* '(\mcb\M|carte)' THEN 'CB' END,
  CASE WHEN "payment_methods" ~* '(esp[eè]ce|liquide)' THEN 'Espèces' END), '')
WHERE "payment_methods" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "barbers" ADD CONSTRAINT "barbers_payment_methods_ck" CHECK ("barbers"."payment_methods" in ('CB', 'Espèces', 'CB, Espèces'));--> statement-breakpoint
ALTER TABLE "salons" ADD CONSTRAINT "salons_payment_methods_ck" CHECK ("salons"."payment_methods" in ('CB', 'Espèces', 'CB, Espèces'));