CREATE TABLE board_devices (
  id TEXT PRIMARY KEY,
  inferred_name TEXT NOT NULL,
  custom_name TEXT,
  kind TEXT NOT NULL DEFAULT 'unknown',
  detail TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL DEFAULT 'sketch',
  current_title TEXT NOT NULL DEFAULT '',
  sketch_id INTEGER,
  pixel_id INTEGER,
  three_id INTEGER,
  visible INTEGER NOT NULL DEFAULT 1,
  view_state TEXT NOT NULL DEFAULT '{}',
  last_interaction_at INTEGER,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
--> statement-breakpoint
ALTER TABLE board_state ADD COLUMN control_device_id TEXT;
--> statement-breakpoint
ALTER TABLE board_state ADD COLUMN voice_device_id TEXT;
--> statement-breakpoint
ALTER TABLE board_state ADD COLUMN voice_device_at INTEGER;
