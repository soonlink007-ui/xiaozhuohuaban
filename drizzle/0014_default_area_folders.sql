ALTER TABLE folders ADD COLUMN area TEXT;
--> statement-breakpoint
CREATE UNIQUE INDEX folders_area_unique ON folders(area) WHERE area IS NOT NULL;
