CREATE TABLE "flow_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"whatsapp_number_id" uuid NOT NULL,
	"client_id" uuid,
	"outbound_message_id" uuid,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"opened_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"result" text,
	"appointment_id" uuid,
	"fallback_at" timestamp with time zone,
	"fallback_reason" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "flow_sessions_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "flow_sessions_result_ck" CHECK ("flow_sessions"."result" in ('rdv', 'deplace', 'annule', 'attente', 'retard', 'collegue')),
	CONSTRAINT "flow_sessions_fallback_ck" CHECK ("flow_sessions"."fallback_reason" in ('demande', 'refus', 'lenteur'))
);
--> statement-breakpoint
ALTER TABLE "flow_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "salon_logos" (
	"salon_id" uuid PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"data" text NOT NULL,
	CONSTRAINT "salon_logos_type_ck" CHECK ("salon_logos"."type" in ('image/png', 'image/jpeg')),
	CONSTRAINT "salon_logos_len_ck" CHECK (char_length("salon_logos"."data") <= 400000)
);
--> statement-breakpoint
ALTER TABLE "salon_logos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "buttons_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "salons" ADD COLUMN "booking_form_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_numbers" ADD COLUMN "flow_id" text;--> statement-breakpoint
ALTER TABLE "flow_sessions" ADD CONSTRAINT "flow_sessions_whatsapp_number_id_whatsapp_numbers_id_fk" FOREIGN KEY ("whatsapp_number_id") REFERENCES "public"."whatsapp_numbers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_sessions" ADD CONSTRAINT "flow_sessions_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_sessions" ADD CONSTRAINT "flow_sessions_outbound_message_id_outbound_messages_id_fk" FOREIGN KEY ("outbound_message_id") REFERENCES "public"."outbound_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_sessions" ADD CONSTRAINT "flow_sessions_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salon_logos" ADD CONSTRAINT "salon_logos_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "flow_sessions_number_created_idx" ON "flow_sessions" USING btree ("whatsapp_number_id","created_at");--> statement-breakpoint
CREATE INDEX "flow_sessions_client_idx" ON "flow_sessions" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "flow_sessions_outbound_idx" ON "flow_sessions" USING btree ("outbound_message_id");