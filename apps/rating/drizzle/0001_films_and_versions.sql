CREATE TABLE "films" (
	"film_id" uuid PRIMARY KEY NOT NULL,
	"release_at" timestamp with time zone,
	"announced_at" timestamp with time zone DEFAULT 'epoch' NOT NULL
);
--> statement-breakpoint
DROP INDEX "film_stats_to_announce";--> statement-breakpoint
ALTER TABLE "film_stats" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "film_stats" ADD COLUMN "announced_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "film_stats_to_announce" ON "film_stats" USING btree ("announced_at") WHERE "film_stats"."version" > "film_stats"."announced_version";