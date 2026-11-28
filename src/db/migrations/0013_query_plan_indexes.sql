CREATE INDEX "auth_verifications_expires_at" ON "auth_verifications" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "clubs_founder" ON "clubs" USING btree ("founder");--> statement-breakpoint
CREATE INDEX "clubs_open_created" ON "clubs" USING btree ("open_to_anyone","created_at","id");--> statement-breakpoint
CREATE INDEX "read_alongs_club" ON "read_alongs" USING btree ("club");--> statement-breakpoint
CREATE INDEX "read_alongs_starts_on" ON "read_alongs" USING btree ("starts_on","id");--> statement-breakpoint
CREATE INDEX "checkpoints_set_by" ON "checkpoints" USING btree ("set_by");