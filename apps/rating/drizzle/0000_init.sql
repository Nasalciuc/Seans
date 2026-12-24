CREATE TABLE "film_stats" (
	"film_id" uuid PRIMARY KEY NOT NULL,
	"votes" integer NOT NULL,
	"sum" integer NOT NULL,
	"histogram" integer[] NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"announced_version" integer DEFAULT 0 NOT NULL,
	"announced_at" timestamp with time zone DEFAULT 'epoch' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "films" (
	"film_id" uuid PRIMARY KEY NOT NULL,
	"release_at" timestamp with time zone,
	"version" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reviews" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"account_id" uuid NOT NULL,
	"film_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reviews_one_each" UNIQUE("account_id","film_id")
);
--> statement-breakpoint
CREATE TABLE "vote_deltas" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"film_id" uuid NOT NULL,
	"value" smallint NOT NULL,
	"delta" smallint NOT NULL,
	"counts_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "votes" (
	"account_id" uuid NOT NULL,
	"film_id" uuid NOT NULL,
	"value" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "votes_account_id_film_id_pk" PRIMARY KEY("account_id","film_id"),
	CONSTRAINT "votes_value" CHECK ("votes"."value" BETWEEN 1 AND 10)
);
--> statement-breakpoint
CREATE TABLE "watchlist" (
	"account_id" uuid NOT NULL,
	"film_id" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "watchlist_account_id_film_id_pk" PRIMARY KEY("account_id","film_id")
);
--> statement-breakpoint
CREATE INDEX "film_stats_to_announce" ON "film_stats" USING btree ("announced_at") WHERE "film_stats"."version" > "film_stats"."announced_version";--> statement-breakpoint
CREATE INDEX "reviews_of_film" ON "reviews" USING btree ("film_id","id");--> statement-breakpoint
CREATE INDEX "vote_deltas_due" ON "vote_deltas" USING btree ("counts_at");--> statement-breakpoint
CREATE INDEX "watchlist_by_age" ON "watchlist" USING btree ("account_id","added_at");