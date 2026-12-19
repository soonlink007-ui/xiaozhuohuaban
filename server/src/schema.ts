import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const drawings = sqliteTable("drawings", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  // Editable document JSON: sketch shapes, pixel grid, or an image-only marker.
  document: text("document").notNull(),
  imageBlobKey: text("image_blob_key"),
  origin: text("origin", { enum: ["user", "sunny"] }).notNull().default("user"),
  // For a Sunny version, the user's drawing it was made from.
  sourceId: integer("source_id"),
  // Autosaved work in progress; a formal save or send clears this.
  isDraft: integer("is_draft", { mode: "boolean" }).notNull().default(false),
  note: text("note"),
  // Favourites are never auto-cleaned or bulk-deleted.
  favorite: integer("favorite", { mode: "boolean" }).notNull().default(false),
  // 素材管理 folder. Null = 未分类 (everything that existed before folders);
  // new work starts in the 临时文件夹 and only that folder auto-expires.
  folderId: integer("folder_id"),
  // Tags JSON: ["角色","怪物",…], presets or the user's own words.
  tags: text("tags").notNull().default("[]"),
  // 临时文件夹就是垃圾桶: set when the user deletes a whole work in any
  // area. The row moves into the system 临时文件夹 and leaves its own
  // area's lists, but nothing is destroyed — opening it from 素材管理,
  // moving it to another folder, or favouriting it clears this. Left
  // there, the folder's retention (7 days by default, counted from this
  // moment) deletes it for good in the daily cleanup.
  trashedAt: integer("trashed_at", { mode: "timestamp_ms" }),
  sentAt: integer("sent_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/** 素材管理 folders, nested as deep as the user likes: a project folder
 *  (a game name) with 角色/物品/怪物/场景 under it, and more under those.
 *  Exactly one folder is the system 临时文件夹 (kind "temp", always at the
 *  root, 7 days by default), and each content tab has one system default
 *  folder (kind "default", `area` naming 涂画/像素2D/3D/像素3D/AI图/照片区/
 *  视频区/音频区/实时视频区, permanent, never auto-deleted).
 *  Retention is a folder property: work expires by the folder it sits in,
 *  favourites always exempt, and every folder the user makes starts
 *  permanent (0) until they choose otherwise. */
export const folders = sqliteTable("folders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  parentId: integer("parent_id"),
  kind: text("kind", { enum: ["project", "temp", "default"] }).notNull().default("project"),
  // For a default folder only: the asset type / tab it belongs to
  // (sketch, pixel, three, pixel3d, image, photo, video, audio,
  // liveframe). Unique where present, so a tab can never get two.
  area: text("area"),
  retentionDays: integer("retention_days").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/** The single board: which drawing is open in each mode, and any Sunny edit in flight. */
export const boardState = sqliteTable("board_state", {
  id: integer("id").primaryKey(),
  activeMode: text("active_mode", { enum: ["sketch", "pixel", "three"] }).notNull().default("sketch"),
  sketchId: integer("sketch_id"),
  pixelId: integer("pixel_id"),
  threeId: integer("three_id"),
  pendingSourceId: integer("pending_source_id"),
  pendingSince: integer("pending_since", { mode: "timestamp_ms" }),
  aiPrompt: text("ai_prompt").notNull().default(""),
  aiStyle: text("ai_style").notNull().default("illustration"),
  aiSize: text("ai_size").notNull().default("square"),
  aiImageId: integer("ai_image_id"),
  // Tool settings JSON (tools, colour, symmetry, zoom, 3D camera, video zone…),
  // synced like everything else so the board reopens exactly as it was left.
  settings: text("settings").notNull().default("{}"),
  videoPrompt: text("video_prompt").notNull().default(""),
  videoSourceKind: text("video_source_kind").notNull().default("sketch"),
  videoSourceId: integer("video_source_id"),
  // The photo open in 照片区.
  photoId: integer("photo_id"),
  // 照片和涂画联动开关, shown only in 照片区 (no linkage switch in 涂画), OFF by
  // default: off, taking/uploading/editing a photo never touches 涂画
  // (a photo already under a sketch is frozen to a copy before it is
  // edited in place); on, a new current photo goes into the chosen
  // layer only and edits to it follow — just that layer's old content
  // is filed in the 临时文件夹 first, every other layer stays.
  photoLink: integer("photo_link", { mode: "boolean" }).notNull().default(false),
  // AI图和涂画单向联动开关, shown in AI图, OFF by default. The prompt makes
  // a two-way link meaningless, so content only ever travels AI图 → 涂画:
  // on, the current AI picture (and each new generation or picked history
  // record) goes straight to the chosen layer with no popup — only
  // that layer changes, just its old content is filed in the
  // 临时文件夹, every other layer including 底图 stays. Sketch
  // edits never travel back to the AI picture, prompt or history.
  aiLink: integer("ai_link", { mode: "boolean" }).notNull().default(false),
  // Legacy column from the brief confirmation design. Linkage now runs
  // directly with no popup (only the replaced layer filed first);
  // this is cleared on linkage and no longer exposed to the client.
  pendingPhotoLink: text("pending_photo_link"),
  // Which 涂画 layer each linkage goes to, chosen beside its own switch
  // （照片区 / AI图区）. Null is the default 底图: the one marked linkage
  // layer at the very bottom, created there if there is none. A layer id
  // means that existing layer of the open sketch becomes the linkage
  // layer — only that layer is replaced, every other layer including
  // 底图 stays exactly as it was. A stale id falls back to 底图.
  photoLinkLayerId: text("photo_link_layer_id"),
  aiLinkLayerId: text("ai_link_layer_id"),
  audioId: integer("audio_id"),
  // Legacy mirror of the 临时文件夹 retention; folders own the real rule.
  retentionDays: integer("retention_days").notNull().default(7),
  // 当前操控设备, hand-picked (null = 自动). The board's content is one
  // cloud copy every device syncs to; this only says which screen Sunny
  // is discussing and where a new Sunny version opens itself.
  controlDeviceId: text("control_device_id"),
  // The device the voice chat is on, marked by Sunny (who can see the
  // chat's device) or by the user in 设置 — the board page itself gets no
  // signal about the shell's microphone. 自动 defaults to it while it
  // also has the board open.
  voiceDeviceId: text("voice_device_id"),
  voiceDeviceAt: integer("voice_device_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/** The exact source picture each video was made from, so Sunny can change the
 *  prompt from chat and regenerate without the client re-uploading it. */
export const videoSourceImages = sqliteTable("video_source_images", {
  videoId: integer("video_id").primaryKey(),
  imageBase64: text("image_base64").notNull(),
  mimeType: text("mime_type").notNull(),
});

/** The current bytes of each photo, so Sunny can read the actual picture
 *  from chat (not just a browser URL), edit it, and write a new version back. */
export const photoImages = sqliteTable("photo_images", {
  photoId: integer("photo_id").primaryKey(),
  imageBase64: text("image_base64").notNull(),
  mimeType: text("mime_type").notNull(),
});

/** Current bytes of each audio file, so Sunny can process it on the cloud machine. */
export const audioFiles = sqliteTable("audio_files", {
  audioId: integer("audio_id").primaryKey(),
  audioBase64: text("audio_base64").notNull(),
  mimeType: text("mime_type").notNull(),
});

/** Undo/redo stacks, kept on the server next to the work they belong to —
 *  in-memory stacks vanished whenever the board page was reloaded or
 *  reopened, so strokes that had autosaved fine suddenly could not be
 *  undone. `past`/`future` are JSON string arrays: whole document JSON
 *  for 涂画/像素2D/3D, {imageBase64,mimeType,width,height} snapshots for
 *  照片 (server-only, never sent to the client as a stack). Capped by
 *  steps and bytes in actions.ts; deleted with the drawing. */
export const undoHistories = sqliteTable("undo_histories", {
  drawingId: integer("drawing_id").primaryKey(),
  past: text("past").notNull().default("[]"),
  future: text("future").notNull().default("[]"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/** Every screen that has opened the board under this account, kept alive
 *  by a heartbeat every couple of seconds while the board is open. The id
 *  is made by the board page and kept in that browser's local storage, so
 *  the same phone / iPad / computer is the same row next time (a cleared
 *  browser or a second browser on one machine reads as another screen).
 *  Content is NOT per device — one cloud board, synced everywhere — so a
 *  row only carries temporary parameters of opening the board there —
 *  its own tab, display area and camera — never project content, and
 *  those parameters expire after a day offline. */
export const boardDevices = sqliteTable("board_devices", {
  id: text("id").primaryKey(),
  inferredName: text("inferred_name").notNull(),
  customName: text("custom_name"),
  kind: text("kind", { enum: ["phone", "tablet", "computer", "unknown"] }).notNull().default("unknown"),
  detail: text("detail").notNull().default(""),
  area: text("area").notNull().default("sketch"),
  currentTitle: text("current_title").notNull().default(""),
  sketchId: integer("sketch_id"),
  pixelId: integer("pixel_id"),
  threeId: integer("three_id"),
  visible: integer("visible", { mode: "boolean" }).notNull().default(true),
  // This screen's own display area: 涂画/像素2D pan+zoom and the 3D
  // camera (orbit, distance, looked-at point), JSON. Saved per device so
  // screens never overwrite each other's view. Temporary only: cleared
  // after a day offline, never written into any drawing.
  viewState: text("view_state").notNull().default("{}"),
  lastInteractionAt: integer("last_interaction_at", { mode: "timestamp_ms" }),
  firstSeenAt: integer("first_seen_at", { mode: "timestamp_ms" }).notNull(),
  lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).notNull(),
});

/** Legacy pre-v1.2 single live frame; adopted into the 临时文件夹 frames on first read, then emptied. */
export const liveFrame = sqliteTable("live_frame", {
  id: integer("id").primaryKey(),
  imageBase64: text("image_base64").notNull(),
  mimeType: text("mime_type").notNull(),
  capturedAt: integer("captured_at", { mode: "timestamp_ms" }).notNull(),
});
