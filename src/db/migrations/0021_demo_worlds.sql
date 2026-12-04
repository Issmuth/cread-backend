ALTER TABLE "readers" DROP CONSTRAINT "readers_reader_no_unique";--> statement-breakpoint
DROP INDEX "readers_name_lower";--> statement-breakpoint
ALTER TABLE "clubs" ADD COLUMN "world" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "read_alongs" ADD COLUMN "world" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "readers" ADD COLUMN "world" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "readers_world_name_lower" ON "readers" USING btree ("world","name_lower");--> statement-breakpoint
CREATE UNIQUE INDEX "readers_world_reader_no" ON "readers" USING btree ("world","reader_no");