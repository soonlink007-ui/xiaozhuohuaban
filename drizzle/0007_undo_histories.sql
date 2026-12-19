CREATE TABLE undo_histories (
  drawing_id INTEGER PRIMARY KEY,
  past TEXT NOT NULL DEFAULT '[]',
  future TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);
