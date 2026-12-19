CREATE TABLE folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  parent_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'project',
  retention_days INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
ALTER TABLE drawings ADD COLUMN folder_id INTEGER;
--> statement-breakpoint
ALTER TABLE drawings ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
