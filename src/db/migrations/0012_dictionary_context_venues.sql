CREATE TABLE "venues" (
	"name" text PRIMARY KEY NOT NULL,
	"street" text NOT NULL,
	"type" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dictionary" ADD COLUMN "context" text DEFAULT '' NOT NULL;