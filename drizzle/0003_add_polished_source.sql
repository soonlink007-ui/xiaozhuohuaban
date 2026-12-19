ALTER TABLE drawings ADD COLUMN source_id INTEGER;
--> statement-breakpoint
ALTER TABLE drawings ADD COLUMN is_draft INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE board_state (
  id INTEGER PRIMARY KEY,
  active_mode TEXT NOT NULL DEFAULT 'sketch',
  sketch_id INTEGER,
  pixel_id INTEGER,
  three_id INTEGER,
  pending_source_id INTEGER,
  pending_since INTEGER,
  ai_prompt TEXT NOT NULL DEFAULT '',
  ai_style TEXT NOT NULL DEFAULT 'illustration',
  ai_size TEXT NOT NULL DEFAULT 'square',
  ai_image_id INTEGER,
  updated_at INTEGER NOT NULL
);
