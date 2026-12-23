CREATE TYPE "public"."film_kind" AS ENUM('film', 'series');--> statement-breakpoint
CREATE TYPE "public"."film_status" AS ENUM('draft', 'published');--> statement-breakpoint
CREATE TABLE "film_genres" (
	"film_id" uuid NOT NULL,
	"genre" text NOT NULL,
	"position" smallint NOT NULL,
	CONSTRAINT "film_genres_film_id_genre_pk" PRIMARY KEY("film_id","genre")
);
--> statement-breakpoint
CREATE TABLE "film_search" (
	"film_id" uuid PRIMARY KEY NOT NULL,
	"titles" text NOT NULL,
	"words" "tsvector" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "film_translations" (
	"film_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"title" text NOT NULL,
	"tagline" text DEFAULT '' NOT NULL,
	"overview" text DEFAULT '' NOT NULL,
	CONSTRAINT "film_translations_film_id_locale_pk" PRIMARY KEY("film_id","locale")
);
--> statement-breakpoint
CREATE TABLE "films" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"slug" text NOT NULL,
	"original_title" text NOT NULL,
	"kind" "film_kind" DEFAULT 'film' NOT NULL,
	"year" smallint NOT NULL,
	"duration_min" smallint NOT NULL,
	"poster_url" text,
	"trailer_youtube_id" text,
	"tmdb_id" integer,
	"open_licence" boolean DEFAULT false NOT NULL,
	"art" jsonb,
	"credits" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"external_ratings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" "film_status" DEFAULT 'draft' NOT NULL,
	"release_at" timestamp with time zone,
	"release_version" integer DEFAULT 0 NOT NULL,
	"votes" integer DEFAULT 0 NOT NULL,
	"rating_average" double precision DEFAULT 0 NOT NULL,
	"rating_weighted" double precision DEFAULT 0 NOT NULL,
	"rating_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "films_slug_unique" UNIQUE("slug"),
	CONSTRAINT "films_tmdbId_unique" UNIQUE("tmdb_id")
);
--> statement-breakpoint
CREATE TABLE "genres" (
	"slug" text PRIMARY KEY NOT NULL,
	"name_ro" text NOT NULL,
	"name_ru" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"type" text NOT NULL,
	"data" jsonb NOT NULL,
	"trace_id" text,
	"occurred_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"locked_until" timestamp with time zone,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "film_genres" ADD CONSTRAINT "film_genres_film_id_films_id_fk" FOREIGN KEY ("film_id") REFERENCES "public"."films"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "film_genres" ADD CONSTRAINT "film_genres_genre_genres_slug_fk" FOREIGN KEY ("genre") REFERENCES "public"."genres"("slug") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "film_search" ADD CONSTRAINT "film_search_film_id_films_id_fk" FOREIGN KEY ("film_id") REFERENCES "public"."films"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "film_translations" ADD CONSTRAINT "film_translations_film_id_films_id_fk" FOREIGN KEY ("film_id") REFERENCES "public"."films"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "film_genres_by_genre" ON "film_genres" USING btree ("genre","film_id");--> statement-breakpoint
CREATE INDEX "film_search_titles" ON "film_search" USING gin ("titles" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "film_search_words" ON "film_search" USING gin ("words");--> statement-breakpoint
CREATE INDEX "films_by_rating" ON "films" USING btree ("rating_weighted","id") WHERE "films"."status" = 'published';--> statement-breakpoint
CREATE INDEX "films_by_year" ON "films" USING btree ("year","id") WHERE "films"."status" = 'published';--> statement-breakpoint
CREATE INDEX "films_by_age" ON "films" USING btree ("id") WHERE "films"."status" = 'published';--> statement-breakpoint
CREATE INDEX "films_by_release" ON "films" USING btree ("release_at","id") WHERE "films"."status" = 'published';--> statement-breakpoint
CREATE INDEX "outbox_pending" ON "outbox" USING btree ("id") WHERE "outbox"."published_at" IS NULL;