CREATE TABLE "inbox_items" (
	"id" text PRIMARY KEY NOT NULL,
	"reader" text NOT NULL,
	"from" text,
	"kind" text NOT NULL,
	"message" jsonb NOT NULL,
	"detail" text,
	"action" jsonb NOT NULL,
	"at" bigint NOT NULL,
	"read" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seals_pressed" (
	"reader" text NOT NULL,
	"seal" text NOT NULL,
	"pressed_on" date NOT NULL,
	CONSTRAINT "seals_pressed_reader_seal_pk" PRIMARY KEY("reader","seal")
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"reader" text PRIMARY KEY NOT NULL,
	"privacy" jsonb NOT NULL,
	"notifications" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "book_versions" (
	"book_id" text NOT NULL,
	"hash" text NOT NULL,
	"text_url" text,
	"cover_url" text NOT NULL,
	"spine_url" text,
	"strip" jsonb,
	"published_at" bigint NOT NULL,
	CONSTRAINT "book_versions_book_id_hash_pk" PRIMARY KEY("book_id","hash")
);
--> statement-breakpoint
CREATE TABLE "books" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"author" text NOT NULL,
	"surname" text NOT NULL,
	"spine_title" text NOT NULL,
	"year" integer NOT NULL,
	"pages" integer NOT NULL,
	"read_minutes" integer NOT NULL,
	"description" text NOT NULL,
	"chapters" integer,
	"spine_height" integer NOT NULL,
	"cloth" text NOT NULL,
	"title_colour" text NOT NULL,
	"current_version" text,
	"search_text" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "drawers" (
	"id" text NOT NULL,
	"variant" text NOT NULL,
	"book_ids" jsonb NOT NULL,
	CONSTRAINT "drawers_id_variant_pk" PRIMARY KEY("id","variant")
);
--> statement-breakpoint
CREATE TABLE "featured" (
	"variant" text NOT NULL,
	"week" date NOT NULL,
	"theme" text NOT NULL,
	"book_ids" jsonb NOT NULL,
	CONSTRAINT "featured_variant_week_pk" PRIMARY KEY("variant","week")
);
--> statement-breakpoint
CREATE TABLE "first_books" (
	"variant" text PRIMARY KEY NOT NULL,
	"book_ids" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "club_members" (
	"club" text NOT NULL,
	"reader" text NOT NULL,
	"notify_new_notes" boolean DEFAULT true NOT NULL,
	"joined_at" bigint NOT NULL,
	CONSTRAINT "club_members_club_reader_pk" PRIMARY KEY("club","reader")
);
--> statement-breakpoint
CREATE TABLE "clubs" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"book_id" text NOT NULL,
	"tagline" text,
	"week" text NOT NULL,
	"due" jsonb NOT NULL,
	"founder" text,
	"meeting" jsonb,
	"open_to_anyone" boolean NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "read_along_members" (
	"read_along" text NOT NULL,
	"reader" text NOT NULL,
	CONSTRAINT "read_along_members_read_along_reader_pk" PRIMARY KEY("read_along","reader")
);
--> statement-breakpoint
CREATE TABLE "read_along_read" (
	"read_along" text NOT NULL,
	"reader" text NOT NULL,
	"date" date NOT NULL,
	CONSTRAINT "read_along_read_read_along_reader_date_pk" PRIMARY KEY("read_along","reader","date")
);
--> statement-breakpoint
CREATE TABLE "read_alongs" (
	"id" text PRIMARY KEY NOT NULL,
	"club" text,
	"book_id" text NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"starts_on" date NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"swap" text NOT NULL,
	"author" text,
	"entry" jsonb NOT NULL,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "paper_books" (
	"id" text PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"catalogue_id" text,
	"title" text NOT NULL,
	"author" text NOT NULL,
	"year" integer,
	"condition" text NOT NULL,
	"edition" text,
	"open_to_swap" boolean NOT NULL,
	"spine" jsonb NOT NULL,
	"cover" jsonb,
	"added_on" date NOT NULL
);
--> statement-breakpoint
CREATE TABLE "swap_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"from" text NOT NULL,
	"to" text NOT NULL,
	"book" text NOT NULL,
	"made_at" bigint NOT NULL,
	"state" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "swaps" (
	"id" text PRIMARY KEY NOT NULL,
	"no" text NOT NULL,
	"request" text,
	"a" text NOT NULL,
	"b" text NOT NULL,
	"book_a" text NOT NULL,
	"book_b" text NOT NULL,
	"agreed_at" bigint NOT NULL,
	"meet_up" jsonb,
	"handover_a" boolean DEFAULT false NOT NULL,
	"handover_b" boolean DEFAULT false NOT NULL,
	"state" text NOT NULL,
	"done_at" bigint,
	CONSTRAINT "swaps_no_unique" UNIQUE("no")
);
--> statement-breakpoint
CREATE TABLE "cohort_members" (
	"cohort" text NOT NULL,
	"reader" text NOT NULL,
	"xp" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "cohort_members_cohort_reader_pk" PRIMARY KEY("cohort","reader")
);
--> statement-breakpoint
CREATE TABLE "cohorts" (
	"id" text PRIMARY KEY NOT NULL,
	"league" text NOT NULL,
	"zone" text NOT NULL,
	"week_ends_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "league_results" (
	"reader" text NOT NULL,
	"week_end" bigint NOT NULL,
	"rank" integer NOT NULL,
	"from" text NOT NULL,
	"to" text NOT NULL,
	"dismissed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "league_results_reader_week_end_pk" PRIMARY KEY("reader","week_end")
);
--> statement-breakpoint
CREATE TABLE "active_minutes" (
	"reader" text NOT NULL,
	"day" date NOT NULL,
	"minutes" integer NOT NULL,
	CONSTRAINT "active_minutes_reader_day_pk" PRIMARY KEY("reader","day")
);
--> statement-breakpoint
CREATE TABLE "page_log" (
	"reader" text NOT NULL,
	"day" date NOT NULL,
	"book_id" text NOT NULL,
	"pages" integer NOT NULL,
	CONSTRAINT "page_log_reader_day_book_id_pk" PRIMARY KEY("reader","day","book_id")
);
--> statement-breakpoint
CREATE TABLE "reading_states" (
	"reader" text NOT NULL,
	"book_id" text NOT NULL,
	"furthest_page" integer DEFAULT 0 NOT NULL,
	"position_offset" integer DEFAULT 0 NOT NULL,
	"last_turn_at" bigint,
	"finished_on" date,
	"daily_parts" boolean DEFAULT false NOT NULL,
	"borrowed_on" date,
	CONSTRAINT "reading_states_reader_book_id_pk" PRIMARY KEY("reader","book_id")
);
--> statement-breakpoint
CREATE TABLE "shelf_entries" (
	"reader" text NOT NULL,
	"book_id" text NOT NULL,
	"shelf" text NOT NULL,
	"position" integer NOT NULL,
	"added_at" bigint NOT NULL,
	CONSTRAINT "shelf_entries_reader_book_id_pk" PRIMARY KEY("reader","book_id")
);
--> statement-breakpoint
CREATE TABLE "note_kudos" (
	"note" text NOT NULL,
	"reader" text NOT NULL,
	CONSTRAINT "note_kudos_note_reader_pk" PRIMARY KEY("note","reader")
);
--> statement-breakpoint
CREATE TABLE "notes" (
	"id" text PRIMARY KEY NOT NULL,
	"book_id" text NOT NULL,
	"page" integer NOT NULL,
	"author" text NOT NULL,
	"audience" text NOT NULL,
	"club" text,
	"text" text NOT NULL,
	"last_page" boolean DEFAULT false NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "place_cache" (
	"query" text PRIMARY KEY NOT NULL,
	"results" jsonb NOT NULL,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "saved_places" (
	"reader" text NOT NULL,
	"name" text NOT NULL,
	"place" jsonb NOT NULL,
	"saved_at" bigint NOT NULL,
	CONSTRAINT "saved_places_reader_name_pk" PRIMARY KEY("reader","name")
);
--> statement-breakpoint
CREATE TABLE "idempotency" (
	"key" text PRIMARY KEY NOT NULL,
	"reader" text NOT NULL,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "moderation_queue" (
	"id" text PRIMARY KEY NOT NULL,
	"reporter" text,
	"subject_kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	"at" bigint NOT NULL,
	"state" text NOT NULL,
	"closed_at" bigint
);
--> statement-breakpoint
CREATE TABLE "push_tokens" (
	"token" text PRIMARY KEY NOT NULL,
	"reader" text NOT NULL,
	"platform" text NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "uploads" (
	"key" text PRIMARY KEY NOT NULL,
	"reader" text NOT NULL,
	"kind" text NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"requested_at" bigint NOT NULL,
	"confirmed_at" bigint,
	"released_at" bigint
);
--> statement-breakpoint
CREATE TABLE "hunt_found" (
	"reader" text NOT NULL,
	"line" text NOT NULL,
	"at" bigint NOT NULL,
	CONSTRAINT "hunt_found_reader_line_pk" PRIMARY KEY("reader","line")
);
--> statement-breakpoint
CREATE TABLE "hunts" (
	"week" date PRIMARY KEY NOT NULL,
	"lines" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "checkpoint_answers" (
	"checkpoint" text NOT NULL,
	"reader" text NOT NULL,
	"passed_at" bigint,
	"misses" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "checkpoint_answers_checkpoint_reader_pk" PRIMARY KEY("checkpoint","reader")
);
--> statement-breakpoint
CREATE TABLE "checkpoints" (
	"id" text PRIMARY KEY NOT NULL,
	"book_id" text NOT NULL,
	"page" integer NOT NULL,
	"race" text,
	"set_by" text,
	"question" text NOT NULL,
	"answers" jsonb NOT NULL,
	"right_index" integer NOT NULL,
	"explanation" text NOT NULL,
	"answer_page" integer NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "race_readers" (
	"race" text NOT NULL,
	"reader" text NOT NULL,
	"joined" boolean NOT NULL,
	"joined_on" date,
	"start_page" integer,
	"finished_on" date,
	CONSTRAINT "race_readers_race_reader_pk" PRIMARY KEY("race","reader")
);
--> statement-breakpoint
CREATE TABLE "race_results" (
	"race" text NOT NULL,
	"reader" text NOT NULL,
	"place" integer NOT NULL,
	"days_first_to_last" integer NOT NULL,
	"xp_earned" integer NOT NULL,
	"checkpoints_passed" integer NOT NULL,
	"questions_set" integer NOT NULL,
	"seal_id" text,
	CONSTRAINT "race_results_race_reader_pk" PRIMARY KEY("race","reader")
);
--> statement-breakpoint
CREATE TABLE "races" (
	"id" text PRIMARY KEY NOT NULL,
	"book_id" text NOT NULL,
	"started_by" text NOT NULL,
	"length" text NOT NULL,
	"rules" jsonb NOT NULL,
	"state" text NOT NULL,
	"created_at" bigint NOT NULL,
	"started_on" date,
	"ends_on" date,
	"ended_on" date,
	"winner" text
);
--> statement-breakpoint
CREATE TABLE "blocks" (
	"blocker" text NOT NULL,
	"blocked" text NOT NULL,
	"at" bigint NOT NULL,
	CONSTRAINT "blocks_blocker_blocked_pk" PRIMARY KEY("blocker","blocked")
);
--> statement-breakpoint
CREATE TABLE "readers" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"name" text NOT NULL,
	"name_lower" text NOT NULL,
	"reader_no" integer NOT NULL,
	"member_since" date NOT NULL,
	"admitted" date NOT NULL,
	"face" jsonb NOT NULL,
	"avatar" jsonb NOT NULL,
	"time_zone" text NOT NULL,
	"onboarding_done" boolean DEFAULT false NOT NULL,
	"created_at" bigint NOT NULL,
	"deleted_at" bigint,
	CONSTRAINT "readers_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "readers_reader_no_unique" UNIQUE("reader_no")
);
--> statement-breakpoint
CREATE TABLE "feed_items" (
	"id" text PRIMARY KEY NOT NULL,
	"actor" text NOT NULL,
	"event" jsonb NOT NULL,
	"pages_today" integer,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feed_kudos" (
	"item" text NOT NULL,
	"reader" text NOT NULL,
	CONSTRAINT "feed_kudos_item_reader_pk" PRIMARY KEY("item","reader")
);
--> statement-breakpoint
CREATE TABLE "friend_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"from" text NOT NULL,
	"to" text NOT NULL,
	"at" bigint NOT NULL,
	"state" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "friendships" (
	"a" text NOT NULL,
	"b" text NOT NULL,
	"since" bigint NOT NULL,
	CONSTRAINT "friendships_a_b_pk" PRIMARY KEY("a","b")
);
--> statement-breakpoint
CREATE TABLE "invite_codes" (
	"code" text PRIMARY KEY NOT NULL,
	"reader" text NOT NULL,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "nudges" (
	"from" text NOT NULL,
	"to" text NOT NULL,
	"day" date NOT NULL,
	"book_id" text,
	CONSTRAINT "nudges_from_to_day_pk" PRIMARY KEY("from","to","day")
);
--> statement-breakpoint
CREATE TABLE "streak_days" (
	"reader" text NOT NULL,
	"day" date NOT NULL,
	"kind" text NOT NULL,
	CONSTRAINT "streak_days_reader_day_pk" PRIMARY KEY("reader","day")
);
--> statement-breakpoint
CREATE TABLE "streaks" (
	"reader" text PRIMARY KEY NOT NULL,
	"freezes" integer DEFAULT 0 NOT NULL,
	"longest" integer DEFAULT 0 NOT NULL,
	"xp_balance" integer DEFAULT 0 NOT NULL,
	"auto_frozen" date,
	"closed_through" date
);
--> statement-breakpoint
CREATE TABLE "xp_log" (
	"id" text PRIMARY KEY NOT NULL,
	"reader" text NOT NULL,
	"at" bigint NOT NULL,
	"amount" integer NOT NULL,
	"source" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dictionary" (
	"word" text PRIMARY KEY NOT NULL,
	"pos" text NOT NULL,
	"definition" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "saved_words" (
	"reader" text NOT NULL,
	"word" text NOT NULL,
	"book_id" text NOT NULL,
	"page" integer NOT NULL,
	"saved_on" date NOT NULL,
	"due" date NOT NULL,
	"rating" text NOT NULL,
	"rated_on" date NOT NULL,
	CONSTRAINT "saved_words_reader_word_pk" PRIMARY KEY("reader","word")
);
--> statement-breakpoint
ALTER TABLE "inbox_items" ADD CONSTRAINT "inbox_items_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_items" ADD CONSTRAINT "inbox_items_from_readers_id_fk" FOREIGN KEY ("from") REFERENCES "public"."readers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seals_pressed" ADD CONSTRAINT "seals_pressed_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_versions" ADD CONSTRAINT "book_versions_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_members" ADD CONSTRAINT "club_members_club_clubs_id_fk" FOREIGN KEY ("club") REFERENCES "public"."clubs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_members" ADD CONSTRAINT "club_members_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clubs" ADD CONSTRAINT "clubs_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clubs" ADD CONSTRAINT "clubs_founder_readers_id_fk" FOREIGN KEY ("founder") REFERENCES "public"."readers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "read_along_members" ADD CONSTRAINT "read_along_members_read_along_read_alongs_id_fk" FOREIGN KEY ("read_along") REFERENCES "public"."read_alongs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "read_along_members" ADD CONSTRAINT "read_along_members_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "read_along_read" ADD CONSTRAINT "read_along_read_read_along_read_alongs_id_fk" FOREIGN KEY ("read_along") REFERENCES "public"."read_alongs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "read_along_read" ADD CONSTRAINT "read_along_read_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "read_alongs" ADD CONSTRAINT "read_alongs_club_clubs_id_fk" FOREIGN KEY ("club") REFERENCES "public"."clubs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "read_alongs" ADD CONSTRAINT "read_alongs_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_entries" ADD CONSTRAINT "chat_entries_swap_swaps_id_fk" FOREIGN KEY ("swap") REFERENCES "public"."swaps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_entries" ADD CONSTRAINT "chat_entries_author_readers_id_fk" FOREIGN KEY ("author") REFERENCES "public"."readers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_books" ADD CONSTRAINT "paper_books_owner_readers_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_books" ADD CONSTRAINT "paper_books_catalogue_id_books_id_fk" FOREIGN KEY ("catalogue_id") REFERENCES "public"."books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swap_requests" ADD CONSTRAINT "swap_requests_from_readers_id_fk" FOREIGN KEY ("from") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swap_requests" ADD CONSTRAINT "swap_requests_to_readers_id_fk" FOREIGN KEY ("to") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swap_requests" ADD CONSTRAINT "swap_requests_book_paper_books_id_fk" FOREIGN KEY ("book") REFERENCES "public"."paper_books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swaps" ADD CONSTRAINT "swaps_request_swap_requests_id_fk" FOREIGN KEY ("request") REFERENCES "public"."swap_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swaps" ADD CONSTRAINT "swaps_a_readers_id_fk" FOREIGN KEY ("a") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swaps" ADD CONSTRAINT "swaps_b_readers_id_fk" FOREIGN KEY ("b") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cohort_members" ADD CONSTRAINT "cohort_members_cohort_cohorts_id_fk" FOREIGN KEY ("cohort") REFERENCES "public"."cohorts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cohort_members" ADD CONSTRAINT "cohort_members_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "league_results" ADD CONSTRAINT "league_results_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "active_minutes" ADD CONSTRAINT "active_minutes_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_log" ADD CONSTRAINT "page_log_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_log" ADD CONSTRAINT "page_log_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reading_states" ADD CONSTRAINT "reading_states_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reading_states" ADD CONSTRAINT "reading_states_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shelf_entries" ADD CONSTRAINT "shelf_entries_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shelf_entries" ADD CONSTRAINT "shelf_entries_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_kudos" ADD CONSTRAINT "note_kudos_note_notes_id_fk" FOREIGN KEY ("note") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_kudos" ADD CONSTRAINT "note_kudos_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_author_readers_id_fk" FOREIGN KEY ("author") REFERENCES "public"."readers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_club_clubs_id_fk" FOREIGN KEY ("club") REFERENCES "public"."clubs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_places" ADD CONSTRAINT "saved_places_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency" ADD CONSTRAINT "idempotency_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_queue" ADD CONSTRAINT "moderation_queue_reporter_readers_id_fk" FOREIGN KEY ("reporter") REFERENCES "public"."readers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_tokens" ADD CONSTRAINT "push_tokens_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hunt_found" ADD CONSTRAINT "hunt_found_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkpoint_answers" ADD CONSTRAINT "checkpoint_answers_checkpoint_checkpoints_id_fk" FOREIGN KEY ("checkpoint") REFERENCES "public"."checkpoints"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkpoint_answers" ADD CONSTRAINT "checkpoint_answers_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkpoints" ADD CONSTRAINT "checkpoints_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkpoints" ADD CONSTRAINT "checkpoints_race_races_id_fk" FOREIGN KEY ("race") REFERENCES "public"."races"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkpoints" ADD CONSTRAINT "checkpoints_set_by_readers_id_fk" FOREIGN KEY ("set_by") REFERENCES "public"."readers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "race_readers" ADD CONSTRAINT "race_readers_race_races_id_fk" FOREIGN KEY ("race") REFERENCES "public"."races"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "race_readers" ADD CONSTRAINT "race_readers_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "race_results" ADD CONSTRAINT "race_results_race_races_id_fk" FOREIGN KEY ("race") REFERENCES "public"."races"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "race_results" ADD CONSTRAINT "race_results_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "races" ADD CONSTRAINT "races_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "races" ADD CONSTRAINT "races_started_by_readers_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_blocker_readers_id_fk" FOREIGN KEY ("blocker") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_blocked_readers_id_fk" FOREIGN KEY ("blocked") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_items" ADD CONSTRAINT "feed_items_actor_readers_id_fk" FOREIGN KEY ("actor") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_kudos" ADD CONSTRAINT "feed_kudos_item_feed_items_id_fk" FOREIGN KEY ("item") REFERENCES "public"."feed_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_kudos" ADD CONSTRAINT "feed_kudos_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friend_requests" ADD CONSTRAINT "friend_requests_from_readers_id_fk" FOREIGN KEY ("from") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friend_requests" ADD CONSTRAINT "friend_requests_to_readers_id_fk" FOREIGN KEY ("to") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_a_readers_id_fk" FOREIGN KEY ("a") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_b_readers_id_fk" FOREIGN KEY ("b") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite_codes" ADD CONSTRAINT "invite_codes_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nudges" ADD CONSTRAINT "nudges_from_readers_id_fk" FOREIGN KEY ("from") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nudges" ADD CONSTRAINT "nudges_to_readers_id_fk" FOREIGN KEY ("to") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "streak_days" ADD CONSTRAINT "streak_days_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "streaks" ADD CONSTRAINT "streaks_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "xp_log" ADD CONSTRAINT "xp_log_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_words" ADD CONSTRAINT "saved_words_reader_readers_id_fk" FOREIGN KEY ("reader") REFERENCES "public"."readers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_words" ADD CONSTRAINT "saved_words_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbox_items_reader_at" ON "inbox_items" USING btree ("reader","at");--> statement-breakpoint
CREATE INDEX "inbox_items_reader_unread" ON "inbox_items" USING btree ("reader","read");--> statement-breakpoint
CREATE INDEX "books_search_trgm" ON "books" USING gin ("search_text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "club_members_reader" ON "club_members" USING btree ("reader");--> statement-breakpoint
CREATE INDEX "read_along_members_reader" ON "read_along_members" USING btree ("reader");--> statement-breakpoint
CREATE INDEX "chat_entries_swap_at" ON "chat_entries" USING btree ("swap","at");--> statement-breakpoint
CREATE INDEX "paper_books_owner" ON "paper_books" USING btree ("owner");--> statement-breakpoint
CREATE INDEX "swap_requests_from_state" ON "swap_requests" USING btree ("from","state");--> statement-breakpoint
CREATE INDEX "swap_requests_to_state" ON "swap_requests" USING btree ("to","state");--> statement-breakpoint
CREATE INDEX "swap_requests_state_made_at" ON "swap_requests" USING btree ("state","made_at");--> statement-breakpoint
CREATE INDEX "swaps_a" ON "swaps" USING btree ("a");--> statement-breakpoint
CREATE INDEX "swaps_b" ON "swaps" USING btree ("b");--> statement-breakpoint
CREATE INDEX "swaps_state_agreed_at" ON "swaps" USING btree ("state","agreed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "cohort_members_reader" ON "cohort_members" USING btree ("reader");--> statement-breakpoint
CREATE INDEX "cohorts_week_ends_at" ON "cohorts" USING btree ("week_ends_at");--> statement-breakpoint
CREATE INDEX "reading_states_book" ON "reading_states" USING btree ("book_id","furthest_page");--> statement-breakpoint
CREATE INDEX "shelf_entries_reader_shelf" ON "shelf_entries" USING btree ("reader","shelf","position");--> statement-breakpoint
CREATE INDEX "notes_book_page" ON "notes" USING btree ("book_id","page");--> statement-breakpoint
CREATE INDEX "notes_author" ON "notes" USING btree ("author");--> statement-breakpoint
CREATE INDEX "idempotency_at" ON "idempotency" USING btree ("at");--> statement-breakpoint
CREATE INDEX "moderation_queue_state_at" ON "moderation_queue" USING btree ("state","at");--> statement-breakpoint
CREATE INDEX "push_tokens_reader" ON "push_tokens" USING btree ("reader");--> statement-breakpoint
CREATE INDEX "uploads_reader" ON "uploads" USING btree ("reader");--> statement-breakpoint
CREATE INDEX "uploads_cleanup" ON "uploads" USING btree ("confirmed_at","released_at");--> statement-breakpoint
CREATE INDEX "checkpoint_answers_reader" ON "checkpoint_answers" USING btree ("reader");--> statement-breakpoint
CREATE INDEX "checkpoints_book_page" ON "checkpoints" USING btree ("book_id","page");--> statement-breakpoint
CREATE INDEX "checkpoints_race" ON "checkpoints" USING btree ("race");--> statement-breakpoint
CREATE INDEX "race_readers_reader" ON "race_readers" USING btree ("reader");--> statement-breakpoint
CREATE INDEX "races_state_ends_on" ON "races" USING btree ("state","ends_on");--> statement-breakpoint
CREATE INDEX "blocks_blocked" ON "blocks" USING btree ("blocked");--> statement-breakpoint
CREATE UNIQUE INDEX "readers_name_lower" ON "readers" USING btree ("name_lower");--> statement-breakpoint
CREATE INDEX "readers_name_trgm" ON "readers" USING gin ("name_lower" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "readers_time_zone" ON "readers" USING btree ("time_zone");--> statement-breakpoint
CREATE INDEX "feed_items_actor_at" ON "feed_items" USING btree ("actor","at");--> statement-breakpoint
CREATE INDEX "friend_requests_to_state" ON "friend_requests" USING btree ("to","state");--> statement-breakpoint
CREATE INDEX "friend_requests_from" ON "friend_requests" USING btree ("from");--> statement-breakpoint
CREATE INDEX "friendships_b" ON "friendships" USING btree ("b");--> statement-breakpoint
CREATE INDEX "xp_log_reader_at" ON "xp_log" USING btree ("reader","at");--> statement-breakpoint
CREATE INDEX "saved_words_reader_due" ON "saved_words" USING btree ("reader","due");