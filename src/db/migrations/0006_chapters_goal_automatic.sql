ALTER TABLE "book_versions" ADD COLUMN "chapters" jsonb;--> statement-breakpoint
ALTER TABLE "checkpoints" ADD COLUMN "automatic" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "readers" ADD COLUMN "daily_goal" integer DEFAULT 20 NOT NULL;