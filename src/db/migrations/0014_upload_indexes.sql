DROP INDEX "uploads_cleanup";--> statement-breakpoint
DROP INDEX "uploads_reader";--> statement-breakpoint
CREATE INDEX "uploads_released" ON "uploads" USING btree ("released_at");--> statement-breakpoint
CREATE INDEX "uploads_unconfirmed" ON "uploads" USING btree ("requested_at") WHERE "uploads"."confirmed_at" is null;--> statement-breakpoint
CREATE INDEX "uploads_reader" ON "uploads" USING btree ("reader","requested_at");