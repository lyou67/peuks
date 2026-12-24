CREATE TABLE "misunderstood_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"type" text NOT NULL,
	"body" text,
	"step" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "misunderstood_type_ck" CHECK ("misunderstood_messages"."type" in ('texte','vocal','photo')),
	CONSTRAINT "misunderstood_body_ck" CHECK ("misunderstood_messages"."type" = 'texte' or "misunderstood_messages"."body" is null),
	CONSTRAINT "misunderstood_len_ck" CHECK (char_length("misunderstood_messages"."body") <= 500)
);
--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "client_erased_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "vocal_noticed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "photo_noticed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "misunderstood_messages" ADD CONSTRAINT "misunderstood_messages_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "misunderstood_created_idx" ON "misunderstood_messages" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "misunderstood_messages" ENABLE ROW LEVEL SECURITY;
