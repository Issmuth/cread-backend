CREATE TABLE "export_bundles" (
	"key" text PRIMARY KEY NOT NULL,
	"reader" text NOT NULL,
	"built_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "export_bundles" ADD CONSTRAINT "export_bundles_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "export_bundles_built_at" ON "export_bundles" USING btree ("built_at");--> statement-breakpoint
CREATE INDEX "export_bundles_reader" ON "export_bundles" USING btree ("reader");--> statement-breakpoint
CREATE INDEX "inbox_items_from" ON "inbox_items" USING btree ("from");--> statement-breakpoint
CREATE INDEX "chat_entries_author" ON "chat_entries" USING btree ("author");--> statement-breakpoint
CREATE INDEX "races_started_by" ON "races" USING btree ("started_by");