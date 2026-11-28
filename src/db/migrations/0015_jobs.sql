CREATE TABLE "job_marks" (
	"key" text PRIMARY KEY NOT NULL,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "job_marks_at" ON "job_marks" USING btree ("at");--> statement-breakpoint
CREATE INDEX "reading_states_daily_parts" ON "reading_states" USING btree ("reader") WHERE "reading_states"."daily_parts";