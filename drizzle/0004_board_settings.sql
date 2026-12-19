ALTER TABLE board_state ADD COLUMN settings TEXT NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE board_state ADD COLUMN video_prompt TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE board_state ADD COLUMN video_source_kind TEXT NOT NULL DEFAULT 'sketch';
--> statement-breakpoint
ALTER TABLE board_state ADD COLUMN video_source_id INTEGER;
--> statement-breakpoint
CREATE TABLE video_source_images (
  video_id INTEGER PRIMARY KEY,
  image_base64 TEXT NOT NULL,
  mime_type TEXT NOT NULL
);
--> statement-breakpoint
ALTER TABLE drawings ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE board_state ADD COLUMN retention_days INTEGER NOT NULL DEFAULT 7;
