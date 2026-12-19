// 素材管理: the old 我的画 and 空间管理 in one place, built for a game
// project's pile of characters, items and monsters. Interaction follows the
// open-source @cubone/react-file-manager (MIT) — nested folders with
// breadcrumbs, multi-select, drag to a folder, grid/list, search — written
// here instead of installed, because this board's works carry tags, folder
// retention, favourites and their own export formats, and the phone layout
// is one screen. Retention is a folder property: the system 临时文件夹
// defaults to 7 days, folders the user makes default to permanent.
import { useEffect, useMemo, useState, type DragEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import { trashDaysText } from "./DeleteButton";
import { emptyPixel, emptySketch, normalizePixelDoc, normalizeSketchDoc } from "./drawing";
import { makeExport, zipBlob } from "./exporters";
import {
glbBlob,
normalizeThreeDoc,
objBlob,
sceneSize,
stlBlob,
threemfBlob,
type ThreeDoc,
} from "./threeScene";

const FIELDS = actionFields<typeof Actions>();

export type AssetDrawing = ApiResponse<typeof api, "listDrawings">["drawings"][number];
type Folder = ApiResponse<typeof api, "listFolders">["folders"][number];
type Storage = ApiResponse<typeof api, "getStorage">;
type EmptyTempPreview = ApiResponse<typeof api, "previewEmptyTempFolder">;
type TransferPlanItem = ApiResponse<typeof api, "previewTransferDrawings">["items"][number];
type FolderPlan = ApiResponse<typeof api, "previewFolderTransfer">;
// Same-name clashes waiting for the user, asked about one dialog at a
// time: 替换这一个 or 不替换, with a tick for "后面遇到重名的也这样处理".
// Nothing has moved yet while these are being answered.
type PendingConflict =
  | {
      kind: "works"; op: "copy" | "move"; ids: number[]; destId: number | null; destLabel: string;
      conflicts: TransferPlanItem[]; index: number;
      decisions: { id: number; action: "replace" | "skip" }[];
    }
  | {
      kind: "folder"; op: "copy" | "move"; folderId: number; destId: number | null; destLabel: string;
      plan: FolderPlan; index: number;
      decisions: { id: number; action: "replace" | "skip" }[];
    };
type Location = { kind: "all" } | { kind: "unfiled" } | { kind: "folder"; id: number };
type Modal =
  | { kind: "create"; parentId: number | null }
  // Pick where checked works (folderId null) or one whole folder goes.
  | { kind: "destination"; op: "copy" | "move"; ids: number[]; folderId: number | null }
  | { kind: "tags"; ids: number[]; bulk: boolean }
  | { kind: "work"; id: number }
  | { kind: "folder"; id: number }
  | { kind: "emptyTemp"; selective: boolean }
  | null;

const TYPES: [string, string][] = [
  ["sketch", "涂画"], ["pixel", "像素2D"], ["three", "3D"], ["pixel3d", "像素3D"],
  ["image", "AI图"], ["photo", "照片"], ["liveframe", "实时帧"], ["video", "视频"], ["audio", "音频"],
];
const typeLabel = (t: string) => TYPES.find(([v]) => v === t)?.[1] ?? t;
// A 音色包 files under 音频区 (its asset type), but the row says what it is.
const workLabel = (d: { mode: string; asset_type: string }) => d.mode === "voicepack" ? "音色包" : typeLabel(d.asset_type);
// The nine system default folders, in the same order as the content tabs.
const DEFAULT_FOLDER_AREAS = ["sketch", "pixel", "three", "pixel3d", "image", "photo", "video", "audio", "liveframe"];
const PRESET_TAGS = ["角色", "物品", "怪物", "场景"];
const retentionLabel = (days: number) => (days > 0 ? `${days} 天自动删除` : "永久保存");

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function safeName(name: string, fallback = "作品") {
  return name.replace(/[\\/:*?"<>|]/g, "").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 80) || fallback;
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function fetchBlob(url: string): Promise<Blob> {
  const r = await fetch(url);
  if (!r.ok) throw new Error("文件没拿下来");
  return r.blob();
}

function extOf(blob: Blob, fallback: string) {
  const t = blob.type.toLowerCase();
  if (t.includes("jpeg")) return "jpg";
  if (t.includes("png")) return "png";
  if (t.includes("webp")) return "webp";
  if (t.includes("gif")) return "gif";
  if (t.includes("webm")) return "webm";
  if (t.includes("mp4")) return "mp4";
  if (t.includes("mpeg")) return "mp3";
  if (t.includes("wav")) return "wav";
  if (t.includes("ogg")) return "ogg";
  if (t.includes("flac")) return "flac";
  return fallback;
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = url;
  });
}

type AssetFile = { name: string; blob: Blob };

/** Every work downloads in its own formats: layered sketch PNG+SVG, pixel
 *  PNG+GIF, 3D GLB/OBJ for a game plus STL/3MF for printing, each with the
 *  editable JSON; pictures, video and audio come down as themselves. */
async function filesFor(d: AssetDrawing): Promise<AssetFile[]> {
  const base = safeName(d.title);
  if (d.mode === "video") {
    if (!d.video?.url) throw new Error(d.video?.status === "pending" ? "视频还在生成" : "这个视频没生成出来");
    const blob = await fetchBlob(d.video.url);
    return [{ name: `${base}.${extOf(blob, "mp4")}`, blob }];
  }
  if (d.mode === "voicepack") {
    // One file, the whole pack: reference clip, measured features and
    // the consent record, importable back in 音频区 as it was.
    const { pack } = await api.exportVoicePack({ id: d.id });
    return [{ name: `${base}.音色包.json`, blob: new Blob([JSON.stringify(pack)], { type: "application/json" }) }];
  }
  if (d.mode === "audio") {
    if (!d.audio_url) throw new Error("这段音频还没做好");
    const blob = await fetchBlob(d.audio_url);
    let ext = extOf(blob, "mp3");
    try {
      const { drawing } = await api.getDrawing({ id: d.id });
      const stored = drawing ? (JSON.parse(drawing.document) as { storedFormat?: string }).storedFormat : "";
      if (stored && /^[a-z0-9]{2,5}$/i.test(stored)) ext = stored.toLowerCase();
    } catch { /* the blob type already said enough */ }
    return [{ name: `${base}.${ext}`, blob }];
  }
  if (d.mode === "image" || d.mode === "photo" || d.mode === "liveframe") {
    if (!d.imageUrl) {
      // A prompt kept before it had ever generated a picture is still a
      // real AI history record: download its words, not an error.
      const { drawing } = await api.getDrawing({ id: d.id });
      const doc = drawing ? JSON.parse(drawing.document) as { ai?: boolean; prompt?: string; style?: string; size?: string } : null;
      if (!drawing || !doc?.ai) throw new Error("这张图还没存下来");
      return [
        { name: `${base}.txt`, blob: new Blob([`提示词：${doc.prompt ?? ""}\n风格：${doc.style ?? ""}\n尺寸：${doc.size ?? ""}\n`], { type: "text/plain;charset=utf-8" }) },
        { name: `${base}.json`, blob: new Blob([drawing.document], { type: "application/json" }) },
      ];
    }
    const blob = await fetchBlob(d.imageUrl);
    return [{ name: `${base}.${extOf(blob, "png")}`, blob }];
  }
  const { drawing } = await api.getDrawing({ id: d.id });
  if (!drawing) throw new Error("这个作品没找到");
  const json = { name: `${base}.json`, blob: new Blob([drawing.document], { type: "application/json" }) };
  const doc = JSON.parse(drawing.document) as Record<string, unknown>;
  if (d.mode === "sketch") {
    const sketch = normalizeSketchDoc(doc);
    const images = new Map<number, HTMLImageElement>();
    for (const id of new Set(sketch.layers.flatMap((l) => (l.image ? [l.image.drawingId] : [])))) {
      const { drawing: original } = await api.getDrawing({ id }).catch(() => ({ drawing: null }));
      const img = original?.imageUrl ? await loadImage(original.imageUrl) : null;
      if (img) images.set(id, img);
    }
    const source = {
      mode: "sketch" as const, title: d.title, sketch, sketchImages: images,
      pixel: emptyPixel(32), white: true, pixelSize: "large" as const,
    };
    const png = await makeExport(source, "png");
    const svg = await makeExport(source, "svg");
    return [{ name: `${base}.png`, blob: png.blob }, { name: `${base}.svg`, blob: svg.blob }, json];
  }
  if (d.mode === "pixel") {
    const pixel = normalizePixelDoc(doc as { size: number; cells: (string | null)[] });
    const source = {
      mode: "pixel" as const, title: d.title, sketch: emptySketch(), sketchImages: new Map(),
      pixel, white: false, pixelSize: "large" as const,
    };
    const png = await makeExport(source, "png");
    const gif = await makeExport(source, "gif");
    return [{ name: `${base}.png`, blob: png.blob }, { name: `${base}.gif`, blob: gif.blob }, json];
  }
  if (d.mode === "three") {
    const three = normalizeThreeDoc(doc as Partial<ThreeDoc>);
    const size = sceneSize(three);
    const longest = Math.max(size.x, size.y, size.z) || 1;
    const printMm = 100 / longest;
    const files: AssetFile[] = [
      { name: `${base}.glb`, blob: glbBlob(three, 1) },
      { name: `${base}.obj`, blob: objBlob(three, 1) },
      { name: `${base}.stl`, blob: stlBlob(three, d.title, printMm) },
      { name: `${base}.3mf`, blob: threemfBlob(three, d.title, printMm) },
      json,
    ];
    if (d.imageUrl) {
      const shot = await fetchBlob(d.imageUrl).catch(() => null);
      if (shot) files.push({ name: `${base}.png`, blob: shot });
    }
    return files;
  }
  if (d.imageUrl) {
    const blob = await fetchBlob(d.imageUrl);
    return [{ name: `${base}.${extOf(blob, "png")}`, blob }, json];
  }
  return [json];
}

function ModalBox({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-20 flex items-end bg-black/45" role="dialog" aria-label={title}>
      <div className="max-h-[90dvh] w-full overflow-y-auto rounded-t-3xl bg-[var(--surface)] px-4 pb-safe pt-4 text-[var(--text)] sm:mx-auto sm:mb-6 sm:max-w-lg sm:rounded-3xl">
        <div className="mb-3 flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-lg font-bold">{title}</h2>
          <button type="button" aria-label="关上" onClick={onClose} className="h-9 w-9 rounded-lg bg-[var(--bg)] text-lg font-bold">×</button>
        </div>
        <div className="pb-4">{children}</div>
      </div>
    </div>
  );
}

function FolderIcon({ temp }: { temp?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className={`h-9 w-9 shrink-0 ${temp ? "text-[var(--dim)]" : "text-[#d99a26]"}`} fill="currentColor" aria-hidden="true">
      <path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h5l2 2.5h8A1.5 1.5 0 0 1 21 8v10.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-13z" opacity="0.55" />
      <path d="M3 9h18v9.5A1.5 1.5 0 0 1 19.5 20h-15A1.5 1.5 0 0 1 3 18.5V9z" />
    </svg>
  );
}

export function AssetManager(p: {
  drawings: AssetDrawing[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  storage: Storage | undefined;
  notice: string;
  onNotice: (text: string) => void;
  onOpen: (d: AssetDrawing) => void;
  onView: (d: AssetDrawing) => void;
  onRenamed: (id: number, title: string) => void;
  onNew: (mode: "sketch" | "pixel" | "three") => void;
  onDeleted: (ids: number[]) => void;
  /** Flush autosaves first, so a download or delete never uses a stale copy. */
  beforeChange: () => Promise<void>;
  /** Bumped by the red 过期提醒 shortcut: land straight in the 临时文件夹. */
  openTempNonce: number;
}) {
  const queryClient = useQueryClient();
  const foldersQuery = useQuery({ queryKey: ["folders"], queryFn: () => api.listFolders({}), refetchInterval: 15000 });
  const folders = foldersQuery.data?.folders ?? [];
  const [location, setLocation] = useState<Location>({ kind: "all" });
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [tagFilter, setTagFilter] = useState("all");
  const [sort, setSort] = useState<"recent" | "oldest" | "name" | "type" | "big" | "small">("recent");
  // Works open one per row: 全部 holds every work in every folder, so big
  // thumbnails mean endless dragging once there are hundreds. 网格 stays
  // one tap away for looking at pictures large.
  const [view, setView] = useState<"grid" | "list">("list");
  const [selected, setSelected] = useState<number[]>([]);
  const [modal, setModal] = useState<Modal>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [folderName, setFolderName] = useState("");
  const [withExamples, setWithExamples] = useState(true);
  const [tagDraft, setTagDraft] = useState<string[]>([]);
  const [customTag, setCustomTag] = useState("");
  const [renameInput, setRenameInput] = useState("");
  const [confirm, setConfirm] = useState("");
  const [emptyPreview, setEmptyPreview] = useState<EmptyTempPreview | null>(null);
  const [managingTemp, setManagingTemp] = useState(false);
  const [pending, setPending] = useState<PendingConflict | null>(null);
  const [applyAll, setApplyAll] = useState(false);

  const folderMap = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);
  const temp = folders.find((f) => f.kind === "temp");
  const defaultFolders = DEFAULT_FOLDER_AREAS.flatMap((area) => {
    const folder = folders.find((f) => f.kind === "default" && f.area === area);
    return folder ? [folder] : [];
  });
  const tempWorks = temp ? p.drawings.filter((d) => d.folder_id === temp.id) : [];
  const storageMap = useMemo(
    () => new Map((p.storage?.items ?? []).map((i) => [i.id, i])),
    [p.storage],
  );
  const bytesOf = (id: number) => storageMap.get(id)?.bytes ?? 0;
  const currentFolder = location.kind === "folder" ? folderMap.get(location.id) ?? null : null;
  const here: Location = location.kind === "folder" && !currentFolder ? { kind: "all" } : location;

  const childrenOf = (parentId: number | null) =>
    folders.filter((f) => f.kind === "project" && f.parent_id === parentId);
  const pathOf = (id: number | null): Folder[] => {
    const out: Folder[] = [];
    const seen = new Set<number>();
    for (let at = id == null ? undefined : folderMap.get(id); at && !seen.has(at.id); at = at.parent_id == null ? undefined : folderMap.get(at.parent_id)) {
      seen.add(at.id);
      out.unshift(at);
    }
    return out;
  };
  const descendantIds = (id: number): number[] => {
    const out = [id];
    for (let i = 0; i < out.length; i++) {
      folders.filter((f) => f.parent_id === out[i]).forEach((f) => out.push(f.id));
    }
    return out;
  };
  const worksIn = (id: number) => {
    const ids = new Set(descendantIds(id));
    return p.drawings.filter((d) => d.folder_id != null && ids.has(d.folder_id));
  };

  const searching = query.trim().length > 0;
  const shownFolders: Folder[] = searching
    ? []
    : here.kind === "all"
      ? [...(temp ? [temp] : []), ...defaultFolders, ...childrenOf(null)]
      : here.kind === "folder" && currentFolder && currentFolder.kind !== "temp"
        ? childrenOf(currentFolder.id)
        : [];
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const scope = (searching && !managingTemp) || here.kind === "all"
      ? p.drawings
      : here.kind === "unfiled"
        ? p.drawings.filter((d) => d.folder_id == null)
        : p.drawings.filter((d) => d.folder_id === (here.kind === "folder" ? here.id : -1));
    // A work's name is its filename (downloads are named from the title),
    // so 名称（文件名） is one order: Chinese by pinyin, numbers by value
    // (第2关 before 第10关). 按类型 groups in tab order, name inside a type.
    // The type filter above stays its own thing: filter first, then sort.
    const byName = (a: AssetDrawing, b: AssetDrawing) =>
      a.title.localeCompare(b.title, "zh-CN", { numeric: true, sensitivity: "base" })
      || b.updated_at.localeCompare(a.updated_at);
    const typeAt = (t: string) => {
      const at = TYPES.findIndex(([v]) => v === t);
      return at < 0 ? TYPES.length : at;
    };
    return scope
      .filter((d) => typeFilter === "all" || d.asset_type === typeFilter)
      .filter((d) => tagFilter === "all" || d.tags.includes(tagFilter))
      .filter((d) => !q || d.title.toLowerCase().includes(q) || d.tags.some((t) => t.toLowerCase().includes(q)))
      .sort((a, b) =>
        sort === "recent" ? b.updated_at.localeCompare(a.updated_at)
        : sort === "oldest" ? a.updated_at.localeCompare(b.updated_at)
        : sort === "name" ? byName(a, b)
        : sort === "type" ? typeAt(a.asset_type) - typeAt(b.asset_type) || byName(a, b)
        : sort === "big" ? bytesOf(b.id) - bytesOf(a.id)
        : bytesOf(a.id) - bytesOf(b.id));
    // bytesOf reads the storage map above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.drawings, here, searching, managingTemp, query, typeFilter, tagFilter, sort, storageMap]);
  const allTags = useMemo(
    () => [...new Set(p.drawings.flatMap((d) => d.tags))].sort(),
    [p.drawings],
  );
  const selectedWorks = p.drawings.filter((d) => selected.includes(d.id));
  const selectedAllTemp = !!temp && selectedWorks.length > 0 && selectedWorks.every((d) => d.folder_id === temp.id);
  const expired = (p.storage?.items ?? []).filter(
    (i) => i.expires_at != null && new Date(i.expires_at).getTime() < Date.now(),
  );

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["drawings"] });
    void queryClient.invalidateQueries({ queryKey: ["storage"] });
    void queryClient.invalidateQueries({ queryKey: ["folders"] });
  };
  const act = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "没弄好，请再试一次。");
    } finally {
      setBusy("");
      refresh();
    }
  };

  const go = (next: Location) => {
    setLocation(next);
    setSelected([]);
    setConfirm("");
    setManagingTemp(false);
  };
  useEffect(() => {
    if (p.openTempNonce > 0 && temp) {
      setQuery(""); setTypeFilter("all"); setTagFilter("all");
      setLocation({ kind: "folder", id: temp.id }); setSelected([]); setConfirm("");
    }
    // Only the shortcut press (or the folder first loading) should jump.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.openTempNonce, temp?.id]);
  const destLabelOf = (folderId: number | null) =>
    folderId == null ? "未分类" : folderMap.get(folderId)?.name ?? "文件夹";
  const skippedText = (skipped: { title: string; reason: string }[]) => {
    if (!skipped.length) return "";
    const shownSkipped = skipped.slice(0, 3).map((x) => `「${x.title}」${x.reason}`).join("、");
    return `；${skipped.length} 个没动：${shownSkipped}${skipped.length > 3 ? " 等" : ""}`;
  };
  const executeWorks = async (
    op: "copy" | "move", ids: number[], destId: number | null, destLabel: string,
    decisions: { id: number; action: "replace" | "skip" }[],
  ) => {
    setBusy(op === "copy" ? "正在复制…" : "正在移动…");
    const r = await api.transferDrawings({ operation: op, ids, folderId: destId, decisions });
    if (r.replaced_ids.length) p.onDeleted(r.replaced_ids);
    setPending(null);
    setModal(null);
    setSelected([]);
    p.onNotice(
      `${op === "copy" ? "复制" : "移动"}了 ${r.done.length} 个到「${destLabel}」`
      + (r.replaced_ids.length
        ? `；替换掉的 ${r.replaced_ids.length} 个旧文件放进临时文件夹了，${trashDaysText(r.retention_days)}`
        : "")
      + skippedText(r.skipped),
    );
  };
  // 复制和移动一个规矩: pick the destination folder first, then every
  // same-name file already there gets its own dialog asking whether to
  // replace that one (with a tick to treat the rest the same way).
  const startWorksTransfer = (op: "copy" | "move", ids: number[], destId: number | null) =>
    act("正在看看目的地有没有重名…", async () => {
      await p.beforeChange();
      const destLabel = destLabelOf(destId);
      const plan = await api.previewTransferDrawings({ operation: op, ids, folderId: destId });
      const conflicts = plan.items.filter((i) => i.status === "conflict");
      setModal(null);
      if (!conflicts.length) {
        await executeWorks(op, ids, destId, destLabel, []);
        return;
      }
      setApplyAll(false);
      setPending({ kind: "works", op, ids, destId, destLabel, conflicts, index: 0, decisions: [] });
    });
  const executeFolder = async (
    op: "copy" | "move", folderId: number, destId: number | null, destLabel: string,
    decisions: { id: number; action: "replace" | "skip" }[] = [],
  ) => {
    setBusy(op === "copy" ? "正在复制整个文件夹…" : "正在移动整个文件夹…");
    const r = await api.transferFolder({ operation: op, folderId, parentId: destId, decisions });
    if (r.replaced_ids.length) p.onDeleted(r.replaced_ids);
    setPending(null);
    setModal(null);
    p.onNotice(r.done
      ? (r.merge
          ? `「${r.title}」的内容合并进「${destLabel}」下面同名的文件夹了，${r.work_count} 个内容`
          : `「${r.title}」连同子文件夹和里面的 ${r.work_count} 个内容${op === "copy" ? "复制" : "移动"}到「${destLabel}」了`)
        + (r.skipped_works ? `；${r.skipped_works} 个没动（重名没替换的、已删除或还在生成的）` : "")
        + (r.source_kept ? "；没替换的还留在原文件夹里" : "")
        + (r.replaced_ids.length
          ? `；替换掉的 ${r.replaced_ids.length} 个旧文件放进临时文件夹了，${trashDaysText(r.retention_days)}`
          : "")
      : r.reason || "这个文件夹没动");
  };
  const startFolderTransfer = (op: "copy" | "move", folderId: number, destId: number | null) =>
    act("正在看看目的地有没有重名…", async () => {
      await p.beforeChange();
      const destLabel = destId == null ? "最外层" : destLabelOf(destId);
      const plan = await api.previewFolderTransfer({ operation: op, folderId, parentId: destId });
      setModal(null);
      if (plan.status === "skip") {
        p.onNotice(plan.reason);
        return;
      }
      if (plan.status === "ready") {
        await executeFolder(op, folderId, destId, destLabel);
        return;
      }
      setApplyAll(false);
      setPending({ kind: "folder", op, folderId, destId, destLabel, plan, index: 0, decisions: [] });
    });
  const chooseConflict = (action: "replace" | "skip") => {
    if (!pending) return;
    const conflicts = pending.kind === "works" ? pending.conflicts : pending.plan.conflicts;
    const current = conflicts[pending.index];
    if (!current) return;
    const decisions = [...pending.decisions, { id: current.id, action }];
    if (applyAll) {
      conflicts.slice(pending.index + 1).forEach((c) => decisions.push({ id: c.id, action }));
    }
    if (!applyAll && pending.index + 1 < conflicts.length) {
      setApplyAll(false);
      setPending({ ...pending, index: pending.index + 1, decisions });
      return;
    }
    void act(pending.op === "copy" ? "正在复制…" : "正在移动…", () => pending.kind === "works"
      ? executeWorks(pending.op, pending.ids, pending.destId, pending.destLabel, decisions)
      : executeFolder(pending.op, pending.folderId, pending.destId, pending.destLabel, decisions));
  };
  const moveToDefaults = (ids: number[]) => act("正在按区转移到默认文件夹…", async () => {
    await p.beforeChange();
    const retrieved = ids.some((id) => p.drawings.find((d) => d.id === id)?.trashed_at);
    const r = await api.moveDrawingsToDefaultFolders({ ids });
    setModal(null);
    setSelected([]);
    const where = [...new Set(r.moved.map((m) => m.folder_name))].join("、");
    p.onNotice(
      `${r.moved.length} 个内容按各自的区放进相应目录了${where ? `：${where}` : ""}`
      + (retrieved ? "；已删除的找回了" : "")
      + (r.moved.length ? "。进那些目录里，可以再对内容做操作、移到自己建的文件夹" : "")
      + (r.skipped_ids.length ? `；${r.skipped_ids.length} 个没找到对应区，没动` : ""),
    );
  });
  const restore = (ids: number[]) => act("正在找回…", async () => {
    const r = await api.restoreDrawings({ ids });
    setSelected([]);
    setModal(null);
    p.onNotice(`${r.restored.length} 个作品找回了，留在临时文件夹；想长留就移到默认/自建文件夹或收藏`);
  });
  const removeMany = (ids: number[]) => act("正在删除…", async () => {
    await p.beforeChange();
    const r = await api.deleteMany({ ids });
    p.onDeleted(r.deleted);
    setSelected([]);
    setConfirm("");
    setModal(null);
    p.onNotice(`${r.deleted.length} 个作品删进临时文件夹（垃圾桶）了${r.deleted.length < ids.length ? "，收藏的和已经在垃圾桶里的没动" : ""}；${trashDaysText(r.retention_days)}`);
  });

  const manageTemp = () => {
    if (!temp) return;
    setQuery("");
    setTypeFilter("all");
    setTagFilter("all");
    setLocation({ kind: "folder", id: temp.id });
    setSelected([]);
    setConfirm("");
    setModal(null);
    setEmptyPreview(null);
    setManagingTemp(true);
    // The popup explains itself in one short line; a notice repeating it
    // would only push rows off the screen.
    p.onNotice("");
  };
  const openEmptyTemp = (ids?: number[]) => act(ids ? "正在看看选中的临时内容…" : "正在看看临时文件夹里有什么…", async () => {
    await p.beforeChange();
    setEmptyPreview(await api.previewEmptyTempFolder(ids ? { ids } : {}));
    setModal({ kind: "emptyTemp", selective: !!ids });
  });
  const emptyTemp = () => {
    const preview = emptyPreview;
    if (!preview?.delete_ids.length) return;
    const selective = modal?.kind === "emptyTemp" && modal.selective;
    return act(selective ? "正在永久删除选中的临时内容…" : "正在清空临时文件夹…", async () => {
      await p.beforeChange();
      const r = await api.emptyTempFolder({ ids: preview.delete_ids });
      p.onDeleted(r.deleted);
      setSelected([]);
      setConfirm("");
      setModal(null);
      setEmptyPreview(null);
      const kept = preview.kept_open_count + preview.kept_referenced_count;
      p.onNotice(
        `${selective ? "选中的临时内容已永久删除" : "临时文件夹已永久清除"} ${r.deleted.length} 个，约释放 ${formatBytes(r.bytes)}`
        + (kept ? `；${kept} 个正在使用或被保留作品引用的留下了` : "")
        + (r.skipped_ids.length ? `；${r.skipped_ids.length} 个确认后状态变了，这次没删` : "")
        + (r.failed_ids.length ? `；${r.failed_ids.length} 个没删掉，可以再试一次` : ""),
      );
    });
  };

  /** Zip works under their folder paths; `root` keeps one folder's own tree. */
  const zipWorks = async (
    works: AssetDrawing[],
    pathFor: (d: AssetDrawing) => string[],
    directories: string[] = [],
  ) => {
    const used = new Set<string>();
    const unique = (path: string) => {
      if (!used.has(path)) { used.add(path); return path; }
      const dot = path.lastIndexOf(".");
      const stem = dot > 0 ? path.slice(0, dot) : path;
      const ext = dot > 0 ? path.slice(dot) : "";
      for (let n = 2; ; n++) {
        const next = `${stem} (${n})${ext}`;
        if (!used.has(next)) { used.add(next); return next; }
      }
    };
    const files: AssetFile[] = directories.map((name) => ({ name: `${name}/`, blob: new Blob([]) }));
    const skipped: string[] = [];
    for (const d of works) {
      try {
        const dir = pathFor(d).map((n) => safeName(n, "文件夹")).join("/");
        (await filesFor(d)).forEach((f) => files.push({ name: unique(dir ? `${dir}/${f.name}` : f.name), blob: f.blob }));
      } catch (e) {
        skipped.push(`${d.title}（${e instanceof Error ? e.message : "没拿下来"}）`);
      }
    }
    return { blob: await zipBlob(files), skipped, count: works.length - skipped.length };
  };
  const folderPathNames = (d: AssetDrawing) =>
    d.folder_id == null ? ["未分类"] : pathOf(d.folder_id).map((f) => f.name);
  const downloadOne = (d: AssetDrawing) => act("正在做文件…", async () => {
    await p.beforeChange();
    const files = await filesFor(d);
    const first = files[0];
    if (files.length === 1 && first) downloadBlob(first.blob, first.name);
    else downloadBlob(await zipBlob(files), `${safeName(d.title)}.zip`);
    p.onNotice(`「${d.title}」已下载到本地${files.length > 1 ? `（${files.map((f) => f.name.split(".").pop()?.toUpperCase()).join("、")} 都在压缩包里）` : ""}`);
  });
  const downloadSelected = () => act("正在打包…", async () => {
    await p.beforeChange();
    const { blob, skipped, count } = await zipWorks(selectedWorks, folderPathNames);
    if (!count) throw new Error(skipped[0] ?? "没有能下载的作品");
    downloadBlob(blob, "小卓画板素材.zip");
    p.onNotice(`${count} 个作品打包下载好了，文件夹结构都在${skipped.length ? `；没进去的：${skipped.join("、")}` : ""}`);
  });
  const downloadFolder = (folder: Folder) => act("正在打包文件夹…", async () => {
    await p.beforeChange();
    const ids = descendantIds(folder.id);
    const relative = (id: number) => {
      const path = pathOf(id);
      const at = path.findIndex((f) => f.id === folder.id);
      return (at >= 0 ? path.slice(at) : [folder]).map((f) => f.name);
    };
    const directories = ids.map((id) => relative(id).map((n) => safeName(n, "文件夹")).join("/"));
    const { blob, skipped, count } = await zipWorks(
      worksIn(folder.id),
      (d) => relative(d.folder_id ?? folder.id),
      directories,
    );
    downloadBlob(blob, `${safeName(folder.name, "文件夹")}.zip`);
    p.onNotice(`「${folder.name}」整个文件夹下载好了，${count} 个作品，子文件夹结构都在${skipped.length ? `；没进去的：${skipped.join("、")}` : ""}`);
  });

  // expires_at comes from the server (favourites, permanent folders and
  // protected 底图 originals have none; a photo or recording left open
  // still expires). The last 24 hours is urgent and shows red, like the
  // scrolling reminder in the 信息区.
  const retentionInfo = (d: AssetDrawing): { line: string; urgent: boolean } | null => {
    const days = d.folder_id == null ? 0 : folderMap.get(d.folder_id)?.retention_days ?? 0;
    const stored = storageMap.get(d.id);
    // In the bin the deletion is what counts, favourite or not, and the
    // card says so first — this is the shot deleted as not good enough,
    // waiting here in case the next ones are worse.
    if (d.trashed_at) {
      if (days <= 0) return { line: "已删除 · 在垃圾桶，不自动删", urgent: false };
      if (stored && !stored.expires_at) return { line: "已删除 · 还在涂画底图层里用着，先不自动删", urgent: false };
      const expiresAt = stored?.expires_at
        ? new Date(stored.expires_at).getTime()
        : new Date(d.trashed_at).getTime() + days * 86_400_000;
      const leftMs = expiresAt - Date.now();
      const urgent = leftMs <= 86_400_000;
      return {
        line: leftMs <= 0 ? "已删除 · ⚠ 已到期，清理时会真删"
          : urgent ? `已删除 · ⚠ 还有 ${Math.max(1, Math.ceil(leftMs / 3_600_000))} 小时自动删除`
          : `已删除 · 还剩 ${Math.min(days, Math.ceil(leftMs / 86_400_000))} 天自动删除`,
        urgent,
      };
    }
    if (d.favorite) return { line: "收藏 · 不自动删", urgent: false };
    if (days <= 0) return null;
    if (stored && !stored.expires_at) return { line: "正在用 · 不自动删", urgent: false };
    const expiresAt = stored?.expires_at
      ? new Date(stored.expires_at).getTime()
      : new Date(d.updated_at).getTime() + days * 86_400_000;
    const leftMs = expiresAt - Date.now();
    const urgent = leftMs <= 86_400_000;
    return {
      line: leftMs <= 0 ? "⚠ 已到期，清理时会删除"
        : urgent ? `⚠ 还有 ${Math.max(1, Math.ceil(leftMs / 3_600_000))} 小时自动删除`
        : `还剩 ${Math.min(days, Math.ceil(leftMs / 86_400_000))} 天自动删除`,
      urgent,
    };
  };
  const retentionLine = (d: AssetDrawing): string | null => retentionInfo(d)?.line ?? null;

  const btn = "rounded-lg bg-[var(--bg)] px-2.5 py-1.5 text-xs font-bold text-[var(--text)] disabled:opacity-35";
  const chip = (active: boolean) =>
    `rounded-lg px-3 py-2 text-sm font-bold ${active ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`;
  const selectClass = "h-10 min-w-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-sm font-semibold text-[var(--text)]";

  const dropProps = (folderId: number | null) => ({
    onDragOver: (e: DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const ids = e.dataTransfer.getData("text/plain").split(",").map(Number).filter((n) => n > 0);
      if (ids.length) void startWorksTransfer("move", ids, folderId);
    },
  });
  const dragProps = (d: AssetDrawing) => ({
    draggable: true,
    onDragStart: (e: DragEvent) => {
      const ids = selected.includes(d.id) && selected.length ? selected : [d.id];
      e.dataTransfer.setData("text/plain", ids.join(","));
      e.dataTransfer.effectAllowed = "move";
    },
  });

  const when = (iso: string) =>
    new Date(iso).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const openWork = (d: AssetDrawing) => {
    setRenameInput(d.title);
    setConfirm("");
    setError("");
    setModal({ kind: "work", id: d.id });
  };
  const openFolderSettings = (f: Folder) => {
    setRenameInput(f.name);
    setConfirm("");
    setError("");
    setModal({ kind: "folder", id: f.id });
  };
  const openTags = (ids: number[], bulk: boolean) => {
    setTagDraft(bulk ? [] : [...(p.drawings.find((d) => d.id === ids[0])?.tags ?? [])]);
    setCustomTag("");
    setError("");
    setModal({ kind: "tags", ids, bulk });
  };
  const destinations = (() => {
    const out: { id: number | null; label: string; depth: number; note: string }[] = [];
    if (temp) out.push({ id: temp.id, label: temp.name, depth: 0, note: `系统自带 · ${retentionLabel(temp.retention_days)}` });
    const walkChildren = (parentId: number, depth: number) => {
      childrenOf(parentId).forEach((f) => {
        out.push({ id: f.id, label: f.name, depth, note: retentionLabel(f.retention_days) });
        walkChildren(f.id, depth + 1);
      });
    };
    defaultFolders.forEach((f) => {
      out.push({ id: f.id, label: f.name, depth: 0, note: `默认文件夹 · ${retentionLabel(f.retention_days)}` });
      walkChildren(f.id, 1);
    });
    childrenOf(null).forEach((f) => {
      out.push({ id: f.id, label: f.name, depth: 0, note: retentionLabel(f.retention_days) });
      walkChildren(f.id, 1);
    });
    out.push({ id: null, label: "未分类", depth: 0, note: "不自动删" });
    return out;
  })();

  const folderItem = (f: Folder) => {
    const works = worksIn(f.id);
    const meta = `${works.length} 个作品 · ${formatBytes(works.reduce((a, d) => a + bytesOf(d.id), 0))} · ${retentionLabel(f.retention_days)}`;
    return (
      <div key={f.id} {...dropProps(f.id)}
        className="flex items-center gap-2 rounded-2xl bg-[var(--surface)] p-2.5">
        <button type="button" aria-label={`打开文件夹 ${f.name}`} onClick={() => go({ kind: "folder", id: f.id })}
          className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <FolderIcon temp={f.kind === "temp"} />
          <span className="min-w-0">
            <span className="block truncate text-sm font-bold">
              {f.name}{f.kind !== "project" && <span className="ml-1.5 text-[10px] font-bold text-[var(--dim)]">{f.kind === "temp" ? "系统自带" : "默认文件夹"}</span>}
            </span>
            <span className="block truncate text-[11px] text-[var(--dim)]">{meta}</span>
          </span>
        </button>
        <button type="button" aria-label={`${f.name} 文件夹操作`} className={btn} onClick={() => openFolderSettings(f)}>操作</button>
      </div>
    );
  };
  const unfiledItem = () => {
    const works = p.drawings.filter((d) => d.folder_id == null);
    return (
      <div {...dropProps(null)} className="flex items-center gap-2 rounded-2xl bg-[var(--surface)] p-2.5">
        <button type="button" aria-label="打开未分类" onClick={() => go({ kind: "unfiled" })}
          className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <FolderIcon temp />
          <span className="min-w-0">
            <span className="block truncate text-sm font-bold">未分类</span>
            <span className="block truncate text-[11px] text-[var(--dim)]">
              {works.length} 个作品 · {formatBytes(works.reduce((a, d) => a + bytesOf(d.id), 0))} · 以前的作品，不自动删
            </span>
          </span>
        </button>
      </div>
    );
  };

  const workThumb = (d: AssetDrawing, className: string) => (
    <button type="button" aria-label={d.trashed_at ? `找回并打开 ${d.title}` : `打开 ${d.title}`} onClick={() => p.onOpen(d)}
      className={`relative block shrink-0 overflow-hidden bg-white ${className}`}>
      {d.imageUrl
        ? <img src={d.imageUrl} alt="" className={`h-full w-full object-contain ${d.trashed_at ? "opacity-55" : ""}`} />
        : <span className="flex h-full w-full items-center justify-center bg-[var(--bg)] text-xs font-bold text-[var(--dim)]">{workLabel(d)}</span>}
      {d.mode === "video" && (
        <span className="absolute inset-0 flex items-center justify-center text-2xl text-white drop-shadow" aria-hidden="true">▶</span>
      )}
    </button>
  );
  const workMeta = (d: AssetDrawing) => {
    const retention = retentionInfo(d);
    const line = retention?.line;
    return (
      <div className="min-w-0">
        <p className="truncate text-sm font-bold">{d.favorite ? "★ " : ""}{d.title}</p>
        <p className="truncate text-[11px] text-[var(--dim)]">
          {workLabel(d)} · {formatBytes(bytesOf(d.id))} · {when(d.updated_at)}
          {d.is_draft ? " · 草稿" : ""}{d.origin === "sunny" ? " · Sunny" : ""}
        </p>
        {(searching || here.kind === "all") && (
          <p className="truncate text-[11px] text-[var(--dim)]">{folderPathNames(d).join(" / ")}</p>
        )}
        {d.tags.length > 0 && (
          <p className="mt-0.5 flex flex-wrap gap-1">
            {d.tags.map((t) => <span key={t} className="rounded bg-[var(--bg)] px-1.5 py-0.5 text-[10px] font-bold">{t}</span>)}
          </p>
        )}
        {line && (
          <p className={`mt-0.5 text-[11px] font-bold ${retention?.urgent ? "text-[#c62f2f] dark:text-[#ff8a8a]" : line.includes("自动删除") ? "text-[#c2540a] dark:text-[#ffb37a]" : "text-[var(--dim)]"}`}>{line}</p>
        )}
      </div>
    );
  };
  // One work per row, like 管理临时文件夹: at most three short lines, so
  // hundreds of works stay a quick drag. 全部 and search hold every folder
  // at once, so the third line names the folder the work actually sits in,
  // with the retention warning right after it.
  const workRowMeta = (d: AssetDrawing) => {
    const retention = retentionInfo(d);
    const where = searching || here.kind === "all" ? folderPathNames(d).join(" / ") : "";
    return (
      <div className="min-w-0">
        <p className="truncate text-sm font-bold leading-5">{d.favorite ? "★ " : ""}{d.title}</p>
        <p className="truncate text-[11px] leading-4 text-[var(--dim)]">
          {workLabel(d)} · {formatBytes(bytesOf(d.id))} · {when(d.updated_at)}
          {d.is_draft ? " · 草稿" : ""}{d.origin === "sunny" ? " · Sunny" : ""}
          {d.tags.length > 0 ? ` · ${d.tags.join(" ")}` : ""}
        </p>
        {(where || retention) && (
          <p className="truncate text-[11px] leading-4 text-[var(--dim)]">
            {where}
            {retention && (
              <span className={`font-bold ${retention.urgent ? "text-[#c62f2f] dark:text-[#ff8a8a]" : retention.line.includes("自动删除") ? "text-[#c2540a] dark:text-[#ffb37a]" : ""}`}>
                {where ? " · " : ""}{retention.line}
              </span>
            )}
          </p>
        )}
      </div>
    );
  };
  const workItem = (d: AssetDrawing) => {
    const checked = selected.includes(d.id);
    // Last 24 hours: red frame and tint, so the files the reminder sent
    // the user here for stand out at a glance.
    const urgent = retentionInfo(d)?.urgent;
    const frame = urgent
      ? "bg-[#fdecec] ring-2 ring-[#e23b3b] dark:bg-[#3a1d22]"
      : `bg-[var(--surface)] ${checked ? "ring-2 ring-[var(--accent)]" : ""}`;
    const checkbox = (
      <input type="checkbox" aria-label={`选择 ${d.title}`} checked={checked} className="h-5 w-5 shrink-0"
        onChange={(e) => setSelected(e.target.checked ? [...selected, d.id] : selected.filter((id) => id !== d.id))} />
    );
    const actions = (
      <div className={view === "list" ? "flex shrink-0 flex-col gap-1 sm:flex-row sm:gap-1.5" : "flex shrink-0 gap-1.5"}>
        {d.trashed_at
          ? <button type="button" aria-label={`找回 ${d.title}`} disabled={!!busy} onClick={() => void restore([d.id])}
              className="rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-bold text-[var(--on-accent)] disabled:opacity-35">找回</button>
          : <button type="button" aria-label={`下载 ${d.title}`} className={btn} disabled={!!busy} onClick={() => void downloadOne(d)}>下载</button>}
        <button type="button" aria-label={`管理 ${d.title}`} className={btn} onClick={() => openWork(d)}>管理</button>
      </div>
    );
    return view === "grid" ? (
      <div key={d.id} {...dragProps(d)} className={`overflow-hidden rounded-2xl ${frame}`}>
        <div className="relative">
          {workThumb(d, "aspect-[4/3] w-full")}
          <span className="absolute left-1.5 top-1.5 flex rounded-lg bg-[var(--surface)]/90 p-1">{checkbox}</span>
        </div>
        <div className="space-y-1.5 p-2.5">
          {workMeta(d)}
          {actions}
        </div>
      </div>
    ) : (
      <div key={d.id} {...dragProps(d)} className={`flex items-center gap-2 rounded-xl px-2 py-1.5 ${frame}`}>
        {checkbox}
        {workThumb(d, "h-12 w-12 rounded-lg")}
        <div className="min-w-0 flex-1">{workRowMeta(d)}</div>
        {actions}
      </div>
    );
  };

  // 管理临时文件夹 is for picking, not looking: one compact row per work
  // (checkbox, a small picture just to tell them apart, name and the facts
  // that identify it), so far more fit on one screen than big thumbnails.
  const tempManageItem = (d: AssetDrawing) => {
    const checked = selected.includes(d.id);
    const retention = retentionInfo(d);
    return (
      <label key={d.id}
        className={`flex cursor-pointer items-center gap-2.5 rounded-xl px-2 py-1.5 ${retention?.urgent ? "bg-[#fdecec] ring-2 ring-[#e23b3b] dark:bg-[#3a1d22]" : `bg-[var(--surface)] ${checked ? "ring-2 ring-[var(--accent)]" : ""}`}`}>
        <input type="checkbox" aria-label={`在管理里选择 ${d.title}`} checked={checked} className="h-5 w-5 shrink-0"
          onChange={(e) => setSelected(e.target.checked ? [...selected, d.id] : selected.filter((id) => id !== d.id))} />
        <span className="relative h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-white">
          {d.imageUrl
            ? <img src={d.imageUrl} alt="" className={`h-full w-full object-contain ${d.trashed_at ? "opacity-55" : ""}`} />
            : <span className="flex h-full w-full items-center justify-center bg-[var(--bg)] px-0.5 text-center text-[10px] font-bold leading-tight text-[var(--dim)]">{workLabel(d)}</span>}
          {d.mode === "video" && <span className="absolute inset-0 flex items-center justify-center text-sm text-white drop-shadow" aria-hidden="true">▶</span>}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-bold leading-5">{d.favorite ? "★ " : ""}{d.title}</span>
          <span className="block truncate text-[11px] leading-4 text-[var(--dim)]">
            {workLabel(d)} · {formatBytes(bytesOf(d.id))} · {when(d.updated_at)}
            {d.is_draft ? " · 草稿" : ""}{d.origin === "sunny" ? " · Sunny" : ""}
            {d.tags.length > 0 ? ` · ${d.tags.join(" ")}` : ""}
          </span>
          {retention && (
            <span className={`block truncate text-[11px] font-bold leading-4 ${retention.urgent ? "text-[#c62f2f] dark:text-[#ff8a8a]" : retention.line.includes("自动删除") ? "text-[#c2540a] dark:text-[#ffb37a]" : "text-[var(--dim)]"}`}>{retention.line}</span>
          )}
        </span>
      </label>
    );
  };

  const total = p.storage?.total_bytes ?? 0;
  const modalWork = modal?.kind === "work" ? p.drawings.find((d) => d.id === modal.id) : undefined;
  const modalFolder = modal?.kind === "folder" ? folderMap.get(modal.id) : undefined;

  return (
    <div className="h-full overflow-y-auto pb-safe">
      <div className="mx-auto max-w-5xl px-3 py-3" style={selectedWorks.length > 0 && !managingTemp ? { paddingBottom: 190 } : undefined}>
        <div className="rounded-2xl bg-[var(--surface)] p-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="text-sm font-bold">总占用 {formatBytes(total)}</p>
            <p className="text-sm text-[var(--dim)]">{p.drawings.length} 个作品 · 存在云机服务器，下载到本地</p>
            {temp && (
              <div className="grid w-full grid-cols-2 gap-1.5 sm:ml-auto sm:w-auto sm:grid-cols-[auto_auto_auto]">
                <button type="button" className={`${btn} col-span-2 justify-self-start whitespace-nowrap !px-2 !text-[11px] sm:col-span-1`} onClick={() => openFolderSettings(temp)}>
                  临时文件夹·{retentionLabel(temp.retention_days)}
                </button>
                <button type="button" disabled={!!busy || tempWorks.length === 0}
                  className="whitespace-nowrap rounded-lg bg-[#fdecec] px-2 py-1.5 text-[11px] font-bold text-[#b42318] disabled:opacity-35 dark:bg-[#3a1d22] dark:text-[#ffaaa2]"
                  onClick={() => void openEmptyTemp()}>
                  清空临时文件夹中的内容
                </button>
                <button type="button" className={`${btn} whitespace-nowrap !px-2 !text-[11px]`} onClick={manageTemp}>管理临时文件夹中的内容</button>
              </div>
            )}
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--bg)]" aria-hidden="true">
            <div className={`h-full ${total > 1.7 * 1024 ** 3 ? "bg-[#e23b3b]" : "bg-[var(--accent)]"}`}
              style={{ width: `${Math.min(100, Math.max(1, (total / (2 * 1024 ** 3)) * 100))}%` }} />
          </div>
          <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">
            临时文件夹就是垃圾桶：新建和随手画的先放这里，任何区点了删除的内容也整份放进这里、标上「已删除」，默认 7 天内能点开找回或提到其他文件夹，没提走才自动删除。下面有涂画、像素2D、3D、像素3D、AI图、照片区、视频区、音频区、实时视频区九个和标签区对应的默认文件夹，默认永久。保留期限是每个文件夹自己的属性，自己建的也默认永久，都能改；没删过的收藏永远不自动删。提醒线 2 GB，不是服务器硬上限。
          </p>
          {expired.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-sm font-semibold">
                {expired.length} 个已到期，共 {formatBytes(expired.reduce((a, i) => a + i.bytes, 0))}，每天会自动清理。
              </p>
              {confirm === "cleanup" ? (
                <button type="button" disabled={!!busy} onClick={() => void act("正在清理…", async () => {
                    await p.beforeChange();
                    // Already expired, so this is the daily cleanup run by
                    // hand — really deleted, never binned for another round.
                    const r = await api.cleanupExpired({});
                    p.onDeleted(r.deleted);
                    setSelected([]);
                    setConfirm("");
                    p.onNotice(`到期的 ${r.deleted.length} 个真的清理掉了`);
                  })}
                  className="h-10 rounded-lg bg-[#e23b3b] px-3 text-sm font-bold text-white">真的清理这 {expired.length} 个</button>
              ) : (
                <button type="button" className={btn} onClick={() => setConfirm("cleanup")}>现在清理</button>
              )}
            </div>
          )}
        </div>

        <div className="mt-2 grid grid-cols-3 gap-1.5">
          {([["sketch", "新建涂画"], ["pixel", "新建像素"], ["three", "新建3D"]] as const).map(([m, label]) => (
            <button key={m} type="button" className="h-10 rounded-xl bg-[var(--surface)] text-sm font-bold" onClick={() => p.onNew(m)}>{label}</button>
          ))}
        </div>

        <nav aria-label="文件夹路径" className="mt-3 flex flex-wrap items-center gap-1 text-sm">
          {here.kind !== "all" && (
            <button type="button"
              className="mr-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 font-bold text-[var(--on-accent)]"
              onClick={() => go(currentFolder?.parent_id != null
                ? { kind: "folder", id: currentFolder.parent_id }
                : { kind: "all" })}>
              ‹ 返回上一层
            </button>
          )}
          <button type="button" aria-current={here.kind === "all" ? "page" : undefined}
            className={`rounded-lg px-2.5 py-1.5 font-bold ${here.kind === "all" ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--surface)]"}`}
            onClick={() => go({ kind: "all" })}>全部</button>
          {here.kind === "unfiled" && (
            <>
              <span className="text-[var(--dim)]" aria-hidden="true">/</span>
              <span {...dropProps(null)} className="rounded-lg bg-[#1b2537] px-2.5 py-1.5 font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]">未分类</span>
            </>
          )}
          {currentFolder && pathOf(currentFolder.id).map((f) => (
            <span key={f.id} className="flex items-center gap-1">
              <span className="text-[var(--dim)]" aria-hidden="true">/</span>
              <button type="button" {...dropProps(f.id)} aria-current={f.id === currentFolder.id ? "page" : undefined}
                className={`max-w-40 truncate rounded-lg px-2.5 py-1.5 font-bold ${f.id === currentFolder.id ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--surface)]"}`}
                onClick={() => go({ kind: "folder", id: f.id })}>{f.name}</button>
            </span>
          ))}
          {currentFolder && (
            <span className="ml-1 text-xs font-bold text-[var(--dim)]">{retentionLabel(currentFolder.retention_days)}</span>
          )}
        </nav>

        <div className="mt-2 flex flex-wrap gap-1.5">
          <button type="button" className="h-10 rounded-xl bg-[var(--accent)] px-3.5 text-sm font-bold text-[var(--on-accent)]"
            onClick={() => {
              setFolderName("");
              setWithExamples(!currentFolder || currentFolder.kind === "temp");
              setError("");
              setModal({ kind: "create", parentId: currentFolder && currentFolder.kind !== "temp" ? currentFolder.id : null });
            }}>
            {currentFolder && currentFolder.kind !== "temp" ? "新建子文件夹" : "新建文件夹"}
          </button>
          {currentFolder && (
            <>
              <button type="button" className={`${btn} h-10 !bg-[var(--surface)]`} disabled={!!busy}
                onClick={() => void downloadFolder(currentFolder)}>下载整个文件夹</button>
              <button type="button" className={`${btn} h-10 !bg-[var(--surface)]`}
                onClick={() => openFolderSettings(currentFolder)}>
                {currentFolder.kind === "temp" ? "保留期限" : "文件夹设置"}
              </button>
            </>
          )}
        </div>


        <div className="mt-2.5 space-y-1.5">
          <input type="search" aria-label="按名称或标签搜索作品" value={query} placeholder={managingTemp ? "在临时文件夹里搜索名称或标签" : "搜索名称或标签，全部文件夹里找"}
            onChange={(e) => { setQuery(e.target.value); setSelected([]); }}
            className="h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-base text-[var(--text)]" />
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            <select aria-label="按类型筛选" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className={selectClass}>
              <option value="all">全部类型</option>
              {TYPES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
            <select aria-label="按标签筛选" value={tagFilter} onChange={(e) => setTagFilter(e.target.value)} className={selectClass}>
              <option value="all">全部标签</option>
              {allTags.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <select aria-label="排序" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className={selectClass}>
              <option value="recent">最近修改</option>
              <option value="oldest">最早修改</option>
              <option value="name">按名称（文件名）</option>
              <option value="type">按类型</option>
              <option value="big">大小：大到小</option>
              <option value="small">大小：小到大</option>
            </select>
            <div className="grid grid-cols-2 gap-1.5" aria-label="显示方式">
              {([["list", "一行一个"], ["grid", "网格"]] as const).map(([v, label]) => (
                <button key={v} type="button" aria-pressed={view === v} className={chip(view === v)} onClick={() => setView(v)}>{label}</button>
              ))}
            </div>
          </div>
        </div>

        {busy && <p role="status" className="mt-2 text-sm font-bold">{busy}</p>}
        {error && !modal && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
        {p.notice && <p role="status" className="mt-2 text-sm font-semibold">{p.notice}</p>}
        {foldersQuery.isError && (
          <div className="mt-3 rounded-2xl bg-[var(--surface)] p-4 text-center">
            <p className="text-sm font-semibold">文件夹没拿下来，作品还在。</p>
            <button type="button" className={`${btn} mt-2`} onClick={() => void foldersQuery.refetch()}>再试一次</button>
          </div>
        )}

        {(shownFolders.length > 0 || (here.kind === "all" && !searching)) && (
          <section aria-label="文件夹" className="mt-3">
            <h3 className="text-sm font-bold text-[var(--dim)]">文件夹</h3>
            <div className="mt-1.5 grid gap-1.5 sm:grid-cols-2">
              {shownFolders.map(folderItem)}
              {here.kind === "all" && !searching && unfiledItem()}
            </div>
            <p className="mt-1 text-[11px] text-[var(--dim)]">勾选下面的作品，最下面就有复制、移动、删除；文件夹点「操作」，可以连同里面的内容整个复制、移动或删除。电脑上也可以把作品拖到文件夹里。</p>
          </section>
        )}

        <section aria-label="作品" className="mt-3">
          <div className="flex items-center gap-2">
            <h3 className="min-w-0 flex-1 text-sm font-bold text-[var(--dim)]">
              {searching
                ? `搜索结果 ${shown.length} 个${managingTemp ? "" : " · 含各文件夹"}`
                : `作品 ${shown.length} 个${here.kind === "all" ? " · 含各文件夹" : ""}`}
            </h3>
            {shown.length > 0 && (
              <button type="button" className={btn}
                onClick={() => setSelected(selected.length === shown.length ? [] : shown.map((d) => d.id))}>
                {selected.length === shown.length ? "取消全选" : "全选这里的"}
              </button>
            )}
          </div>
          {p.loading && <p className="py-10 text-center text-[var(--dim)]">正在拿作品…</p>}
          {p.error && (
            <div className="mt-2 rounded-2xl bg-[var(--surface)] p-4 text-center">
              <p className="text-sm font-semibold">作品没拿下来。</p>
              <button type="button" className={`${btn} mt-2`} onClick={p.onRetry}>再试一次</button>
            </div>
          )}
          {!p.loading && !p.error && shown.length === 0 && (
            <p className="py-8 text-center text-sm text-[var(--dim)]">
              {searching || typeFilter !== "all" || tagFilter !== "all"
                ? "没有符合的作品，换个词或把筛选放回全部。"
                : here.kind === "folder"
                  ? "这个文件夹里还没有作品。选中别处的作品点「移动」，就能放进来。"
                  : "还没有作品。新建和随手画的会先放进临时文件夹。"}
            </p>
          )}
          <div className={view === "grid" ? "mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" : "mt-1.5 space-y-1.5"}>
            {shown.map(workItem)}
          </div>
        </section>

        {selectedWorks.length > 0 && !managingTemp && (
          <div className="fixed inset-x-0 bottom-0 z-10 pb-safe">
            <div className="mx-auto max-w-5xl px-3 pb-2">
              <div className="rounded-2xl bg-[var(--surface)] p-2.5 shadow-lg ring-1 ring-[var(--border)]">
                <p className="text-sm font-bold">选中 {selectedWorks.length} 个 · {formatBytes(selectedWorks.reduce((a, d) => a + bytesOf(d.id), 0))}</p>
                <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                  <button type="button" className="h-11 rounded-lg bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)] disabled:opacity-35" disabled={!!busy}
                    onClick={() => { setError(""); setModal({ kind: "destination", op: "copy", ids: selected, folderId: null }); }}>复制</button>
                  <button type="button" className="h-11 rounded-lg bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)] disabled:opacity-35" disabled={!!busy}
                    onClick={() => { setError(""); setModal({ kind: "destination", op: "move", ids: selected, folderId: null }); }}>移动</button>
                  <button type="button" className="h-11 rounded-lg bg-[#fdecec] text-sm font-bold text-[#b42318] disabled:opacity-35 dark:bg-[#3a1d22] dark:text-[#ffaaa2]" disabled={!!busy}
                    onClick={() => void removeMany(selected)}>删除</button>
                  <button type="button" className={`${btn} h-11`} onClick={() => { setSelected([]); setConfirm(""); }}>清空选择</button>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <button type="button" className={`${btn} h-9`} disabled={!!busy}
                    onClick={() => void downloadSelected()}>批量下载 ZIP</button>
                  {selectedAllTemp && (
                    <button type="button" className={`${btn} h-9`} disabled={!!busy}
                      onClick={() => void moveToDefaults(selectedWorks.map((d) => d.id))}>一键放到相应的目录</button>
                  )}
                  <button type="button" className={`${btn} h-9`} onClick={() => openTags(selected, true)}>加标签</button>
                  <button type="button" className={`${btn} h-9`} disabled={!!busy} onClick={() => void act("正在收藏…", async () => {
                    await api.setFavoriteMany({ ids: selected, favorite: true });
                    p.onNotice(`${selected.length} 个作品收藏好了，不自动删`);
                  })}>收藏</button>
                  <button type="button" className={`${btn} h-9`} disabled={!!busy} onClick={() => void act("正在取消收藏…", async () => {
                    await api.setFavoriteMany({ ids: selected, favorite: false });
                    p.onNotice("取消收藏了，按所在文件夹的期限走");
                  })}>取消收藏</button>
                  {selectedWorks.some((d) => d.trashed_at) && (
                    <button type="button" className="h-9 rounded-lg bg-[var(--accent)] px-3 text-xs font-bold text-[var(--on-accent)]" disabled={!!busy}
                      onClick={() => void restore(selectedWorks.filter((d) => d.trashed_at).map((d) => d.id))}>找回已删除的</button>
                  )}
                  {selectedAllTemp && (
                    <button type="button" disabled={!!busy} onClick={() => void openEmptyTemp(selectedWorks.map((d) => d.id))}
                      className="h-9 rounded-lg bg-[#fdecec] px-3 text-xs font-bold text-[#b42318] disabled:opacity-35 dark:bg-[#3a1d22] dark:text-[#ffaaa2]">永久删除选中的</button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {managingTemp && currentFolder?.kind === "temp" && (
        <div className="fixed inset-0 z-[15] flex items-end bg-black/45" role="dialog" aria-label="管理临时文件夹中的内容">
          <div className="flex max-h-[94dvh] w-full flex-col rounded-t-3xl bg-[var(--bg)] text-[var(--text)] sm:mx-auto sm:mb-6 sm:max-w-3xl sm:rounded-3xl">
            <div className="shrink-0 px-4 pb-2 pt-4">
              <div className="flex items-center gap-2">
                <h2 className="min-w-0 flex-1 text-lg font-bold">管理临时文件夹中的内容</h2>
                <button type="button" className={btn} onClick={() => { setQuery(""); go({ kind: "all" }); }}>完成</button>
              </div>
              <p className="mt-1 text-xs leading-5 text-[var(--dim)]">
                一行一个，点哪一行就勾选哪一个。勾选后一键按各自的区放到相应的目录（永久保存）；放好点「完成」，进那些目录里再移到自己建的文件夹。不要的可以永久删除选中的。已选 {selectedWorks.length} 个。
              </p>
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                <button type="button" disabled={!selectedWorks.length || !!busy}
                  className="h-11 rounded-xl bg-[var(--accent)] px-2 text-sm font-bold text-[var(--on-accent)] disabled:opacity-35"
                  onClick={() => void moveToDefaults(selectedWorks.map((d) => d.id))}>
                  一键放到相应的目录
                </button>
                <button type="button" disabled={!selectedWorks.length || !!busy}
                  className="h-11 rounded-xl bg-[#fdecec] px-2 text-sm font-bold text-[#b42318] disabled:opacity-35 dark:bg-[#3a1d22] dark:text-[#ffaaa2]"
                  onClick={() => void openEmptyTemp(selectedWorks.map((d) => d.id))}>
                  永久删除选中的
                </button>
              </div>
              <div className="mt-2 flex gap-1.5">
                <input type="search" aria-label="在临时文件夹管理里搜索" value={query} placeholder="搜索名称或标签"
                  onChange={(e) => { setQuery(e.target.value); setSelected([]); }}
                  className="h-11 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-base text-[var(--text)]" />
                {shown.length > 0 && (
                  <button type="button" className={`${btn} h-11 !bg-[var(--surface)]`}
                    onClick={() => setSelected(selected.length === shown.length ? [] : shown.map((d) => d.id))}>
                    {selected.length === shown.length ? "取消全选" : "全选临时内容"}
                  </button>
                )}
              </div>
              {busy && <p role="status" className="mt-2 text-sm font-bold">{busy}</p>}
              {error && !modal && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
              {p.notice && <p role="status" className="mt-2 text-sm font-semibold">{p.notice}</p>}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-safe">
              <p className="py-1 text-sm font-bold text-[var(--dim)]">临时内容 {shown.length} 个</p>
              {shown.length === 0
                ? <p className="py-10 text-center text-sm text-[var(--dim)]">{searching ? "临时文件夹里没有符合的内容。" : "临时文件夹里现在没有内容。"}</p>
                : <div className="space-y-1.5 pb-4">{shown.map(tempManageItem)}</div>}
            </div>
          </div>
        </div>
      )}

      {modal?.kind === "create" && (
        <ModalBox title={modal.parentId == null ? "新建文件夹" : "新建子文件夹"} onClose={() => setModal(null)}>
          <label className="block text-sm font-bold" htmlFor="asset-folder-name">
            {modal.parentId == null ? "文件夹名字，比如游戏名" : "子文件夹名字"}
          </label>
          <input id="asset-folder-name" {...FIELDS.createFolder.name} value={folderName} autoFocus
            placeholder={modal.parentId == null ? "比如：森林大冒险" : "比如：主角"}
            onChange={(e) => setFolderName(e.target.value)}
            className="mt-1.5 h-12 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base" />
          {modal.parentId == null && (
            <label className="mt-3 flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" checked={withExamples} className="h-5 w-5"
                onChange={(e) => setWithExamples(e.target.checked)} />
              同时建角色、物品、怪物、场景四个子文件夹
            </label>
          )}
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">自己建的文件夹默认永久保存，之后能在文件夹设置里改成 7 天、30 天等。子文件夹下面还能再建。</p>
          {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
          <button type="button" disabled={!!busy}
            className="mt-3 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50"
            onClick={() => {
              if (!folderName.trim()) { setError("先给文件夹起个名字。"); return; }
              void act("正在建文件夹…", async () => {
                const r = await api.createFolder({
                  name: folderName.trim(), parentId: modal.parentId,
                  withExamples: modal.parentId == null && withExamples,
                });
                setModal(null);
                go({ kind: "folder", id: r.folder.id });
                p.onNotice(`「${r.folder.name}」建好了，永久保存`);
              });
            }}>创建</button>
        </ModalBox>
      )}

      {modal?.kind === "destination" && (() => {
        const verb = modal.op === "copy" ? "复制" : "移动";
        const folder = modal.folderId == null ? null : folderMap.get(modal.folderId);
        // A folder goes to the top level or into another folder — never
        // into the 临时文件夹, 未分类, itself or its own subfolders.
        const excluded = new Set(modal.folderId == null ? [] : descendantIds(modal.folderId));
        const choices = modal.folderId == null
          ? destinations
          : [
              { id: null, label: "最外层", depth: 0, note: "全部里面" },
              ...destinations.filter((d) => d.id != null && d.id !== temp?.id && !excluded.has(d.id)),
            ];
        return (
          <ModalBox
            title={folder ? `${verb}整个「${folder.name}」到` : `${verb} ${modal.ids.length} 个作品到`}
            onClose={() => setModal(null)}>
            <p className="mb-2 text-xs leading-5 text-[var(--dim)]">
              {folder
                ? `连同子文件夹和里面的全部内容一起${verb}。目标下面有相同名称的子文件夹，就把内容合并进去；`
                : modal.op === "copy" ? "原件不动，目的地放一份独立副本。" : ""}
              文件有重名的，会逐个问你是否替换。
            </p>
            <div className="space-y-1">
              {choices.map((d) => (
                <button key={d.id ?? "root"} type="button" disabled={!!busy}
                  aria-label={`${verb}到 ${d.label}`}
                  style={{ paddingLeft: `${12 + d.depth * 18}px` }}
                  className="flex min-h-11 w-full items-center gap-2 rounded-xl bg-[var(--bg)] pr-3 text-left"
                  onClick={() => void (modal.folderId == null
                    ? startWorksTransfer(modal.op, modal.ids, d.id)
                    : startFolderTransfer(modal.op, modal.folderId, d.id))}>
                  <FolderIcon temp={d.id == null || folderMap.get(d.id)?.kind === "temp"} />
                  <span className="min-w-0 flex-1 truncate text-sm font-bold">{d.label}</span>
                  <span className="shrink-0 text-[11px] text-[var(--dim)]">{d.note}</span>
                </button>
              ))}
            </div>
            {busy && <p role="status" className="mt-2 text-sm font-bold">{busy}</p>}
            {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
          </ModalBox>
        );
      })()}

      {pending && (() => {
        const verb = pending.op === "copy" ? "复制" : "移动";
        const conflicts = pending.kind === "works" ? pending.conflicts : pending.plan.conflicts;
        const current = conflicts[pending.index];
        if (!current) return null;
        const where = pending.kind === "folder" ? pending.plan.conflicts[pending.index]?.where : undefined;
        const more = pending.index + 1 < conflicts.length;
        const source = p.drawings.find((d) => d.id === current.id);
        return (
          <div className="fixed inset-0 z-30 flex items-center bg-black/45 px-4" role="alertdialog" aria-label="目的地有重名的文件">
            <div className="mx-auto w-full max-w-md rounded-3xl bg-[var(--surface)] px-4 py-4 text-[var(--text)]">
              <h2 className="text-lg font-bold">
                目的地有重名的文件
                {conflicts.length > 1 && (
                  <span className="ml-2 text-sm font-semibold text-[var(--dim)]">{pending.index + 1} / {conflicts.length}</span>
                )}
              </h2>
              <p className="mt-2 break-all text-base font-bold leading-6">「{current.title}」</p>
              <p className="mt-1.5 text-sm leading-6 text-[var(--dim)]">
                {pending.kind === "folder"
                  ? `目标下面有同名的文件夹，内容会合并进去；合并时「${where ?? pending.plan.title}」里`
                  : `「${pending.destLabel}」里`}
                已经有{current.conflict_count > 1 ? ` ${current.conflict_count} 个` : "一个"}同名的文件
                {source ? `（要${verb}的这个是${workLabel(source)}）` : ""}。是否替换？
                被替换掉的旧文件会放进临时文件夹，{trashDaysText(temp?.retention_days ?? 7)}。
              </p>
              {more && (
                <label className="mt-3 flex items-center gap-2 text-sm font-semibold">
                  <input type="checkbox" aria-label="后面遇到重名的也这样处理" checked={applyAll} className="h-5 w-5 shrink-0"
                    onChange={(e) => setApplyAll(e.target.checked)} />
                  后面遇到重名的也这样处理（还有 {conflicts.length - pending.index - 1} 个）
                </label>
              )}
              {busy && <p role="status" className="mt-2 text-sm font-bold">{busy}</p>}
              {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
              <div className="mt-4 grid grid-cols-2 gap-1.5">
                <button type="button" disabled={!!busy} onClick={() => chooseConflict("skip")}
                  className={`${btn} h-12 !text-sm`}>不替换，跳过这一个</button>
                <button type="button" disabled={!!busy} onClick={() => chooseConflict("replace")}
                  className="h-12 rounded-xl bg-[var(--accent)] px-3 text-sm font-bold text-[var(--on-accent)] disabled:opacity-50">
                  替换这一个
                </button>
              </div>
              <button type="button" disabled={!!busy} className={`${btn} mt-1.5 h-10 w-full`}
                onClick={() => { setPending(null); p.onNotice(`这次${verb}取消了，什么都没动`); }}>
                取消整个{verb}
              </button>
            </div>
          </div>
        );
      })()}

      {modal?.kind === "tags" && (
        <ModalBox title={modal.bulk ? `给 ${modal.ids.length} 个作品加标签` : "标签"} onClose={() => setModal(null)}>
          <div className="flex flex-wrap gap-1.5">
            {[...new Set([...PRESET_TAGS, ...allTags, ...tagDraft])].map((t) => (
              <button key={t} type="button" aria-pressed={tagDraft.includes(t)} className={chip(tagDraft.includes(t))}
                onClick={() => setTagDraft(tagDraft.includes(t) ? tagDraft.filter((x) => x !== t) : [...tagDraft, t])}>{t}</button>
            ))}
          </div>
          <div className="mt-3 flex gap-1.5">
            <input aria-label="自定义标签" value={customTag} placeholder="自己的标签，比如：第一关"
              onChange={(e) => setCustomTag(e.target.value)}
              className="h-11 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base" />
            <button type="button" className={`${btn} h-11 px-3.5`} onClick={() => {
              const t = customTag.trim();
              if (!t) { setError("先写一个标签。"); return; }
              setTagDraft([...new Set([...tagDraft, t])]);
              setCustomTag("");
              setError("");
            }}>加上</button>
          </div>
          {modal.bulk && <p className="mt-2 text-xs text-[var(--dim)]">批量是往原有标签上加，不会把原来的冲掉。</p>}
          {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
          <button type="button" disabled={!!busy}
            className="mt-3 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50"
            onClick={() => {
              if (modal.bulk && !tagDraft.length) { setError("先选一个标签，或者写自己的。"); return; }
              void act("正在存标签…", async () => {
                await api.setDrawingTags({ ids: modal.ids, tags: tagDraft, mode: modal.bulk ? "add" : "replace" });
                setModal(null);
                p.onNotice("标签存好了");
              });
            }}>存好标签</button>
        </ModalBox>
      )}

      {modal?.kind === "work" && modalWork && (
        <ModalBox title={modalWork.title} onClose={() => setModal(null)}>
          <p className="text-sm text-[var(--dim)]">
            {workLabel(modalWork)} · {formatBytes(bytesOf(modalWork.id))} · {folderPathNames(modalWork).join(" / ")}
            {retentionInfo(modalWork)
              ? <> · <span className={retentionInfo(modalWork)?.urgent ? "font-bold text-[#c62f2f] dark:text-[#ff8a8a]" : ""}>{retentionLine(modalWork)}</span></>
              : " · 不自动删"}
          </p>
          {modalWork.tags.length > 0 && <p className="mt-1 text-sm">标签：{modalWork.tags.join("、")}</p>}
          {modalWork.trashed_at && (
            <p className="mt-2 rounded-xl bg-[var(--bg)] px-3 py-2.5 text-sm leading-6">
              这份已经删进临时文件夹这个垃圾桶了，内容原样都在。点「找回并打开」、提到其他文件夹或收藏，就找回了；一直放着没提走，期限到了才自动真删。
            </p>
          )}
          <label className="mt-3 block text-sm font-bold" htmlFor="asset-work-name">名字</label>
          <div className="mt-1.5 flex gap-1.5">
            <input id="asset-work-name" {...FIELDS.renameDrawing.title} value={renameInput}
              onChange={(e) => setRenameInput(e.target.value)}
              className="h-11 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base" />
            <button type="button" className={`${btn} h-11 px-3.5`} disabled={!!busy} onClick={() => {
              if (!renameInput.trim()) { setError("名字不能为空。"); return; }
              void act("正在改名…", async () => {
                await p.beforeChange();
                const r = await api.renameDrawing({ id: modalWork.id, title: renameInput.trim() });
                p.onRenamed(modalWork.id, r.title);
                p.onNotice(`改名好了：${r.title}`);
              });
            }}>改名</button>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-1.5">
            <button type="button" className="h-11 rounded-xl bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)]"
              onClick={() => { setModal(null); p.onOpen(modalWork); }}>{modalWork.trashed_at ? "找回并打开" : "打开"}</button>
            {modalWork.trashed_at && (
              <button type="button" className={`${btn} h-11`} disabled={!!busy}
                onClick={() => void restore([modalWork.id])}>找回，先不打开</button>
            )}
            <button type="button" className={`${btn} h-11`} disabled={!!busy}
              onClick={() => void downloadOne(modalWork)}>下载到本地</button>
            <button type="button" className={`${btn} h-11`} disabled={!!busy} onClick={() => void act("正在存收藏…", async () => {
              await api.setFavorite({ id: modalWork.id, favorite: !modalWork.favorite });
              p.onNotice(modalWork.favorite ? "取消收藏了，按所在文件夹的期限走" : modalWork.trashed_at ? "收藏好了，也从垃圾桶找回了，不自动删" : "收藏好了，不自动删");
            })}>{modalWork.favorite ? "取消收藏" : "收藏保留"}</button>
            <button type="button" className={`${btn} h-11`} onClick={() => { setError(""); setModal({ kind: "destination", op: "copy", ids: [modalWork.id], folderId: null }); }}>复制到文件夹</button>
            <button type="button" className={`${btn} h-11`} onClick={() => { setError(""); setModal({ kind: "destination", op: "move", ids: [modalWork.id], folderId: null }); }}>{modalWork.folder_id === temp?.id ? "转移到其他文件夹" : "移动到文件夹"}</button>
            <button type="button" className={`${btn} h-11`} onClick={() => openTags([modalWork.id], false)}>编辑标签</button>
            {(modalWork.imageUrl || modalWork.video?.url) && (
              <button type="button" className={`${btn} h-11`} onClick={() => { setModal(null); p.onView(modalWork); }}>
                {modalWork.mode === "video" ? "播放视频" : "看大图"}
              </button>
            )}
          </div>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">
            下载按类型给格式：涂画 PNG、SVG，像素2D PNG、GIF，像素3D和3D 给 GLB、OBJ、STL、3MF，都带可编辑 JSON；照片、AI图、视频、音频是原文件。
          </p>
          {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
          {modalWork.trashed_at ? (confirm === "forever" ? (
            <button type="button" disabled={!!busy}
              className="mt-3 h-11 w-full rounded-xl bg-[#e23b3b] text-sm font-bold text-white"
              onClick={() => void act("正在彻底删除…", async () => {
                await p.beforeChange();
                await api.deleteForever({ id: modalWork.id });
                p.onDeleted([modalWork.id]);
                setSelected(selected.filter((id) => id !== modalWork.id));
                setModal(null);
                p.onNotice(`「${modalWork.title}」彻底删掉了，找不回`);
              })}>马上彻底删除，找不回</button>
          ) : (
            <button type="button" className={`${btn} mt-3 h-11 w-full`} onClick={() => setConfirm("forever")}>不等到期，彻底删除</button>
          )) : confirm === "work" ? (
            <button type="button" disabled={!!busy}
              className="mt-3 h-11 w-full rounded-xl bg-[#e23b3b] text-sm font-bold text-white"
              onClick={() => void act("正在删除…", async () => {
                await p.beforeChange();
                const r = await api.deleteDrawing({ id: modalWork.id });
                p.onDeleted([modalWork.id]);
                setSelected(selected.filter((id) => id !== modalWork.id));
                setModal(null);
                p.onNotice(`「${modalWork.title}」删进临时文件夹（垃圾桶）了，还能找回；${trashDaysText(r.retention_days)}`);
              })}>删进垃圾桶{modalWork.favorite ? "（这是收藏的）" : ""}</button>
          ) : (
            <button type="button" className={`${btn} mt-3 h-11 w-full`} onClick={() => setConfirm("work")}>删除这个作品</button>
          )}
        </ModalBox>
      )}

      {modal?.kind === "folder" && modalFolder && (
        <ModalBox title={modalFolder.name} onClose={() => setModal(null)}>
          <p className="text-sm text-[var(--dim)]">
            {modalFolder.kind === "temp" ? "系统自带 · 垃圾桶：新建的先放这里，删掉的也进这里等找回" : modalFolder.kind === "default" ? `默认文件夹 · 和「${modalFolder.name}」标签区对应，名字不改、不能删` : pathOf(modalFolder.id).map((f) => f.name).join(" / ")}
            {" · "}{worksIn(modalFolder.id).length} 个作品
          </p>
          {modalFolder.kind === "project" && (
            <>
              <label className="mt-3 block text-sm font-bold" htmlFor="asset-folder-rename">名字</label>
              <div className="mt-1.5 flex gap-1.5">
                <input id="asset-folder-rename" {...FIELDS.renameFolder.name} value={renameInput}
                  onChange={(e) => setRenameInput(e.target.value)}
                  className="h-11 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base" />
                <button type="button" className={`${btn} h-11 px-3.5`} disabled={!!busy} onClick={() => {
                  if (!renameInput.trim()) { setError("名字不能为空。"); return; }
                  void act("正在改名…", async () => {
                    await api.renameFolder({ id: modalFolder.id, name: renameInput.trim() });
                    p.onNotice("文件夹改名好了");
                  });
                }}>改名</button>
              </div>
            </>
          )}
          <h3 className="mt-4 text-sm font-bold">整个文件夹</h3>
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            <button type="button" className="h-11 rounded-xl bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)]" disabled={!!busy}
              onClick={() => { setError(""); setModal({ kind: "destination", op: "copy", ids: [], folderId: modalFolder.id }); }}>
              复制整个文件夹到…
            </button>
            {modalFolder.kind === "project" ? (
              <button type="button" className="h-11 rounded-xl bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)]" disabled={!!busy}
                onClick={() => { setError(""); setModal({ kind: "destination", op: "move", ids: [], folderId: modalFolder.id }); }}>
                移动整个文件夹到…
              </button>
            ) : (
              <p className="flex items-center text-xs leading-5 text-[var(--dim)]">
                {modalFolder.kind === "temp" ? "临时文件夹是系统自带的，不能移动或删除" : "默认文件夹和标签区对应，不能移动或删除"}
              </p>
            )}
          </div>
          <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">
            连同子文件夹和里面的全部内容一起，先指定目标文件夹。复制的是一份独立副本，原件不动；目标下面有相同名称的子文件夹，就把内容合并进去，合并时文件重名逐个问你是否替换。
          </p>
          <h3 className="mt-4 text-sm font-bold">保留期限（这个文件夹的属性）</h3>
          {modalFolder.kind === "default" ? (
            <p className="mt-1.5 rounded-xl bg-[var(--bg)] px-3 py-2.5 text-sm font-semibold">永久保存，不自动删除。</p>
          ) : (<>
          <div className="mt-1.5 flex flex-wrap gap-1.5" aria-label="保留期限">
            {([[7, "7 天"], [30, "30 天"], [90, "90 天"], [0, "永久"]] as const).map(([days, label]) => (
              <button key={days} type="button" aria-pressed={modalFolder.retention_days === days}
                className={chip(modalFolder.retention_days === days)} disabled={!!busy}
                onClick={() => void act("正在存期限…", async () => {
                  await api.setFolderRetention({ id: modalFolder.id, days });
                  p.onNotice(`「${modalFolder.name}」现在是${retentionLabel(days)}，收藏的仍然不删`);
                })}>{label}</button>
            ))}
          </div>
          <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">
            直接放在这个文件夹里的作品超过期限就会自动删除：没删过的从最后修改起算（收藏和正在打开的豁免），临时文件夹垃圾桶里已删除的从点删除起算、收藏过的也一样，没找回没提走才真删。子文件夹各有自己的期限。
          </p>
          </>)}
          <button type="button" className="mt-3 h-11 w-full rounded-xl bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)]" disabled={!!busy}
            onClick={() => void downloadFolder(modalFolder)}>下载整个文件夹（保留目录结构）</button>
          {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
          {modalFolder.kind === "project" && (
            <button type="button" disabled={!!busy}
              className="mt-3 h-11 w-full rounded-xl bg-[#fdecec] text-sm font-bold text-[#b42318] disabled:opacity-35 dark:bg-[#3a1d22] dark:text-[#ffaaa2]"
              onClick={() => void act("正在删除整个文件夹…", async () => {
                await p.beforeChange();
                const inside = location.kind === "folder" && descendantIds(modalFolder.id).includes(location.id);
                const r = await api.deleteFolderWithContents({ id: modalFolder.id });
                p.onDeleted(r.deleted_ids);
                setSelected([]);
                setModal(null);
                if (inside) go(modalFolder.parent_id == null ? { kind: "all" } : { kind: "folder", id: modalFolder.parent_id });
                p.onNotice(`「${modalFolder.name}」连同子文件夹删掉了，里面的 ${r.deleted_ids.length} 个内容放进临时文件夹了，${trashDaysText(r.retention_days)}`);
              })}>
              删除整个文件夹（连里面的内容）
            </button>
          )}
          {modalFolder.kind === "project" && (confirm === "folder" ? (
            <button type="button" disabled={!!busy}
              className="mt-3 h-11 w-full rounded-xl bg-[#e23b3b] text-sm font-bold text-white"
              onClick={() => void act("正在删文件夹…", async () => {
                await api.deleteFolder({ id: modalFolder.id });
                setModal(null);
                go(modalFolder.parent_id == null ? { kind: "all" } : { kind: "folder", id: modalFolder.parent_id });
                p.onNotice("文件夹删掉了，里面的作品和子文件夹移到上一级，没有丢");
              })}>真的删文件夹，作品移到上一级</button>
          ) : (
            <button type="button" className={`${btn} mt-3 h-11 w-full`} onClick={() => setConfirm("folder")}>删除这个文件夹</button>
          ))}
        </ModalBox>
      )}
      {modal?.kind === "emptyTemp" && emptyPreview && (
        <ModalBox title={modal.selective ? "永久删除选中的临时内容" : "清空临时文件夹中的内容"} onClose={() => { setModal(null); setEmptyPreview(null); }}>
          {emptyPreview.delete_count > 0 ? (
            <>
              <p className="text-base font-bold leading-7">
                会永久删除 {emptyPreview.delete_count} 个，约释放 {formatBytes(emptyPreview.bytes)}，删了找不回。
              </p>
              <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
                其中已经点过删除的 {emptyPreview.trashed_count} 个，还没点删除的临时内容 {emptyPreview.ordinary_count} 个
                {emptyPreview.favorite_count > 0 ? `；里面有收藏 ${emptyPreview.favorite_count} 个，也会一起永久删除` : ""}。
                其他文件夹和未分类不动{modal.selective ? "，没勾选的临时内容也不动" : "，确认后刚进来的新内容也不会被这次删掉"}。
                {emptyPreview.unavailable_count > 0 ? `另有 ${emptyPreview.unavailable_count} 个已经不在临时文件夹，这次不动。` : ""}
              </p>
            </>
          ) : (
            <p className="text-base font-bold leading-7">{modal.selective ? "选中的内容现在没有能安全永久删除的。" : "现在没有能安全清除的临时内容。"}</p>
          )}
          {(emptyPreview.kept_open_count > 0 || emptyPreview.kept_referenced_count > 0) && (
            <p className="mt-3 rounded-xl bg-[var(--bg)] px-3 py-2.5 text-sm leading-6">
              {modal.selective ? "选中的里面还有" : "临时文件夹里还有"} {emptyPreview.kept_open_count + emptyPreview.kept_referenced_count} 个会留下：
              {emptyPreview.kept_open_count > 0 ? `正在打开、正在使用或处理中的 ${emptyPreview.kept_open_count} 个` : ""}
              {emptyPreview.kept_open_count > 0 && emptyPreview.kept_referenced_count > 0 ? "；" : ""}
              {emptyPreview.kept_referenced_count > 0 ? `被保留作品或其撤销记录引用的原图 ${emptyPreview.kept_referenced_count} 个` : ""}。
              这样不会把当前画布清掉，也不会让项目作品缺图；等它们不再使用后，再清空就能删。
            </p>
          )}
          {!modal.selective && (
            <button type="button" className={`${btn} mt-3 h-11 w-full !text-sm`} disabled={!!busy} onClick={manageTemp}>
              管理临时文件夹中的内容
            </button>
          )}
          {busy && <p role="status" className="mt-3 text-sm font-bold">{busy}</p>}
          {error && <p role="alert" className="mt-3 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{error}</p>}
          {emptyPreview.delete_count > 0 ? (
            <div className="mt-4 grid grid-cols-2 gap-1.5">
              <button type="button" className={`${btn} h-12 !text-sm`} disabled={!!busy}
                onClick={() => { setModal(null); setEmptyPreview(null); }}>取消</button>
              <button type="button" className="h-12 rounded-xl bg-[#e23b3b] px-3 text-sm font-bold text-white disabled:opacity-50"
                disabled={!!busy} onClick={() => void emptyTemp()}>
                {modal.selective ? "确认永久删除" : "确认全部清空"} {emptyPreview.delete_count} 个
              </button>
            </div>
          ) : (
            <button type="button" className={`${btn} mt-4 h-12 w-full !text-sm`}
              onClick={() => { setModal(null); setEmptyPreview(null); }}>知道了</button>
          )}
        </ModalBox>
      )}
    </div>
  );
}
