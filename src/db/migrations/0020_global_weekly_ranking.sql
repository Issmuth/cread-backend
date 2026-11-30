CREATE TABLE "ranking_weeks" (
	"week_end" bigint PRIMARY KEY NOT NULL,
	"closed_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "weekly_xp" (
	"reader" text NOT NULL,
	"week_end" bigint NOT NULL,
	"xp" integer DEFAULT 0 NOT NULL,
	"reached_at" bigint NOT NULL,
	CONSTRAINT "weekly_xp_reader_week_end_pk" PRIMARY KEY("reader","week_end")
);
--> statement-breakpoint
ALTER TABLE "league_results" ADD COLUMN "size" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "weekly_xp" ADD CONSTRAINT "weekly_xp_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "weekly_xp_week_xp" ON "weekly_xp" USING btree ("week_end","xp");--> statement-breakpoint
-- results of the tiered weeks have no size: put their cards away
UPDATE "league_results" SET "dismissed" = true;
