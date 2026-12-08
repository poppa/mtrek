CREATE TABLE "named_trek_album" (
	"id" text PRIMARY KEY NOT NULL,
	"trekId" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "named_trek_album" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rating" ALTER COLUMN "selectionId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "album_selection" ADD COLUMN "namedAlbumId" text;--> statement-breakpoint
ALTER TABLE "rating" ADD COLUMN "namedAlbumId" text;--> statement-breakpoint
ALTER TABLE "rating" ADD COLUMN "namedRoundId" text;--> statement-breakpoint
ALTER TABLE "trek_round" ADD COLUMN "namedRatingParticipantIds" text[];--> statement-breakpoint
ALTER TABLE "named_trek_album" ADD CONSTRAINT "named_trek_album_trekId_trek_id_fk" FOREIGN KEY ("trekId") REFERENCES "public"."trek"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "named_trek_album_trek_id_idx" ON "named_trek_album" USING btree ("trekId");--> statement-breakpoint
ALTER TABLE "album_selection" ADD CONSTRAINT "album_selection_namedAlbumId_named_trek_album_id_fk" FOREIGN KEY ("namedAlbumId") REFERENCES "public"."named_trek_album"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rating" ADD CONSTRAINT "rating_namedAlbumId_named_trek_album_id_fk" FOREIGN KEY ("namedAlbumId") REFERENCES "public"."named_trek_album"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rating" ADD CONSTRAINT "rating_namedRoundId_trek_round_id_fk" FOREIGN KEY ("namedRoundId") REFERENCES "public"."trek_round"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "album_selection_named_album_id_idx" ON "album_selection" USING btree ("namedAlbumId");--> statement-breakpoint
CREATE UNIQUE INDEX "rating_named_album_user_idx" ON "rating" USING btree ("namedAlbumId","userId");--> statement-breakpoint
CREATE INDEX "rating_named_round_id_idx" ON "rating" USING btree ("namedRoundId");--> statement-breakpoint
ALTER TABLE "rating" ADD CONSTRAINT "rating_album_target" CHECK (("rating"."selectionId" is not null and "rating"."namedAlbumId" is null and "rating"."namedRoundId" is null)
				or ("rating"."selectionId" is null and "rating"."namedAlbumId" is not null and "rating"."namedRoundId" is not null));--> statement-breakpoint
-- Existing picks remain distinct albums and keep their original ratings.
INSERT INTO "named_trek_album" ("id", "trekId")
SELECT selection."id", round."trekId"
FROM "album_selection" selection
JOIN "trek_round" round ON round."id" = selection."roundId"
JOIN "trek" trek ON trek."id" = round."trekId"
WHERE trek."type" = 'named';
--> statement-breakpoint
UPDATE "album_selection" selection
SET "namedAlbumId" = album."id"
FROM "named_trek_album" album
WHERE album."id" = selection."id";
--> statement-breakpoint
UPDATE "rating" rating
SET "namedAlbumId" = selection."namedAlbumId",
	"namedRoundId" = selection."roundId",
	"selectionId" = NULL
FROM "album_selection" selection
WHERE selection."id" = rating."selectionId" AND selection."namedAlbumId" IS NOT NULL;
