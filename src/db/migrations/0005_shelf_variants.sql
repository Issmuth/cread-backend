DROP INDEX "shelf_entries_reader_shelf";--> statement-breakpoint
ALTER TABLE "shelf_entries" DROP CONSTRAINT "shelf_entries_reader_book_id_pk";--> statement-breakpoint
ALTER TABLE "shelf_entries" ADD COLUMN "variant" text DEFAULT 'all' NOT NULL;--> statement-breakpoint
ALTER TABLE "shelf_entries" ADD CONSTRAINT "shelf_entries_reader_shelf_variant_book_id_pk" PRIMARY KEY("reader","shelf","variant","book_id");--> statement-breakpoint
CREATE INDEX "shelf_entries_book" ON "shelf_entries" USING btree ("book_id");--> statement-breakpoint
CREATE INDEX "shelf_entries_reader_shelf" ON "shelf_entries" USING btree ("reader","shelf","variant","position");
