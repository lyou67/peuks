CREATE TABLE "client_durations" (
	"client_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	"minutes" integer,
	"reviewed_at" timestamp with time zone,
	CONSTRAINT "client_durations_client_id_service_id_pk" PRIMARY KEY("client_id","service_id"),
	CONSTRAINT "client_durations_minutes_ck" CHECK ("client_durations"."minutes" is null or "client_durations"."minutes" between 5 and 480)
);
--> statement-breakpoint
ALTER TABLE "client_durations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "supplements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"barber_id" uuid NOT NULL,
	"name" text NOT NULL,
	"duration_minutes" integer NOT NULL,
	"price_cents" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplements_duration_ck" CHECK ("supplements"."duration_minutes" >= 0),
	CONSTRAINT "supplements_price_ck" CHECK ("supplements"."price_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "supplements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "moved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "supplement_names" text;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "supplement_minutes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "supplement_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "measured_minutes" integer;--> statement-breakpoint
ALTER TABLE "services" ADD COLUMN "duration_reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "client_durations" ADD CONSTRAINT "client_durations_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_durations" ADD CONSTRAINT "client_durations_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplements" ADD CONSTRAINT "supplements_barber_id_barbers_id_fk" FOREIGN KEY ("barber_id") REFERENCES "public"."barbers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "supplements_barber_idx" ON "supplements" USING btree ("barber_id");