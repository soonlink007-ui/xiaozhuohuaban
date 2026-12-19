ALTER TABLE board_state ADD COLUMN photo_id INTEGER;
--> statement-breakpoint
CREATE TABLE photo_images (
  photo_id INTEGER PRIMARY KEY,
  image_base64 TEXT NOT NULL,
  mime_type TEXT NOT NULL
);
--> statement-breakpoint
ALTER TABLE board_state ADD COLUMN audio_id INTEGER;
--> statement-breakpoint
CREATE TABLE audio_files (
  audio_id INTEGER PRIMARY KEY,
  audio_base64 TEXT NOT NULL,
  mime_type TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE live_frame (
  id INTEGER PRIMARY KEY,
  image_base64 TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  captured_at INTEGER NOT NULL
);
