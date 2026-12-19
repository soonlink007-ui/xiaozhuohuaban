import { useEffect, useRef, useState, type PointerEvent as RPE } from "react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { makePhotoExport, type PhotoExportFormat } from "./exporters";
import { DeleteButton, trashDaysText } from "./DeleteButton";
import { PhotoLinkPanel, type SketchLayerOption } from "./PhotoLink";
const FIELDS = actionFields<typeof Actions>();

type Doc = {
  kind: "photo"; width: number; height: number; originalName?: string;
  originalFormat?: string; storedFormat?: string; editLog?: string[];
  sunnyRequest?: string; sunnyRequestAt?: number; sunnyStatus?: string; sunnyError?: string;
};
type Tool = "none" | "crop" | "mosaic" | "blur";
type CropRect = { x: number; y: number; w: number; h: number };
type PhotoLinkResult = ApiResponse<typeof api, "putPhotoOnSketch">["link"];
const btn = "rounded-lg bg-[var(--bg)] px-3 py-2 text-sm font-bold text-[var(--text)] disabled:opacity-40";
const chip = (on: boolean) => `rounded-lg px-3 py-2 text-sm font-bold ${on ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`;
const FILTERS: [string, string][] = [
  ["原图", ""], ["黑白", "grayscale(1)"], ["复古", "sepia(0.65) contrast(0.92)"],
  ["鲜艳", "saturate(1.7) contrast(1.05)"], ["暖色", "sepia(0.35) saturate(1.25)"],
  ["冷色", "hue-rotate(18deg) saturate(1.1)"], ["柔和", "contrast(0.88) brightness(1.06)"],
];
const FORMATS: [PhotoExportFormat, string][] = [
  ["jpg", "JPG"], ["jpeg", "JPEG"], ["png", "PNG"], ["webp", "WebP"], ["gif", "GIF"],
  ["bmp", "BMP"], ["svg", "SVG"], ["tiff", "TIFF"], ["avif", "AVIF"], ["heic", "HEIC"], ["pdf", "PDF"],
];

function clone(c: HTMLCanvasElement) {
  const n = document.createElement("canvas"); n.width = c.width; n.height = c.height;
  n.getContext("2d")?.drawImage(c, 0, 0); return n;
}
export function encodeImageCanvas(c: HTMLCanvasElement) {
  const ctx = c.getContext("2d", { willReadFrequently: true });
  let alpha = false;
  if (ctx) {
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 16) if ((d[i] ?? 255) < 250) { alpha = true; break; }
  }
  const mimeType = alpha ? "image/png" as const : "image/jpeg" as const;
  return { imageBase64: c.toDataURL(mimeType, 0.92).split(",")[1] ?? "", mimeType, stored: alpha ? "PNG" : "JPEG" };
}
export async function decodeImageFile(file: File): Promise<HTMLCanvasElement> {
  const ext = (file.name.split(".").pop() ?? "").toLowerCase();
  let src: ImageBitmap | HTMLImageElement | null = null;
  // from-image: a phone-camera shot keeps the way up it was taken (EXIF).
  if (ext !== "svg") { try { src = await createImageBitmap(file, { imageOrientation: "from-image" }); } catch { src = null; } }
  if (!src) {
    const url = URL.createObjectURL(file);
    try {
      src = await new Promise<HTMLImageElement>((res, rej) => {
        const img = new Image(); img.onload = () => res(img); img.onerror = () => rej(new Error("decode"));
        img.src = url;
      });
    } catch {
      URL.revokeObjectURL(url);
      if (["heic", "heif"].includes(ext) || /hei[cf]/i.test(file.type))
        throw new Error("这台设备的浏览器解不了 HEIC/HEIF，没能转换。请在相册里把这张导出或分享成 JPG，再上传；或者截图后上传。");
      if (["tif", "tiff"].includes(ext))
        throw new Error("这个浏览器解不了 TIFF，没能转换。请先转成 JPG 或 PNG 再上传。");
      throw new Error(`这个格式（${ext.toUpperCase() || file.type || "未知"}）浏览器读不出来。支持 JPG/JPEG/JFIF、PNG、WebP、GIF、BMP、SVG、AVIF、ICO；HEIC/HEIF、TIFF 要这台设备的浏览器能解，能解会自动转换。`);
    }
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  const w0 = "naturalWidth" in src ? src.naturalWidth || 1024 : src.width;
  const h0 = "naturalHeight" in src ? src.naturalHeight || 1024 : src.height;
  const scale = Math.min(1, 2048 / Math.max(w0, h0));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w0 * scale)); c.height = Math.max(1, Math.round(h0 * scale));
  c.getContext("2d")?.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

export function PhotoBoard({ onTrace, onEditInSketch, sketchLayers, photoLinkLayerId, onPhotoLinkLayerChange, onVideo, photoLink, photoLinkBusy, photoLinkMessage, onTogglePhotoLink, onPhotoLinkResult, onOpenTemp }: {
  onTrace: (id: number) => void; onEditInSketch: (id: number) => void;
  sketchLayers: SketchLayerOption[]; photoLinkLayerId: string | null;
  onPhotoLinkLayerChange: (layerId: string | null) => void;
  onVideo: (id: number) => void;
  photoLink: boolean; photoLinkBusy: boolean; photoLinkMessage: string;
  onTogglePhotoLink: () => void; onPhotoLinkResult: (link: PhotoLinkResult) => void; onOpenTemp: () => void;
}) {
  // 联动结果统一回 App：不弹窗，只换选中图层、那一层旧内容单独留档；
  // 已联动或满 12 层没联动，都把消息显示在开关行里。
  const noteLink = (link: PhotoLinkResult) => onPhotoLinkResult(link);
  const qc = useQueryClient();
  const state = useQuery({ queryKey: ["photo"], queryFn: () => api.getPhotoState({}), staleTime: 0, refetchOnWindowFocus: true, refetchIntervalInBackground: true, refetchInterval: 3000 });
  const current = state.data?.current ?? null;
  const [base, setBase] = useState<HTMLCanvasElement | null>(null);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [tool, setTool] = useState<Tool>("none");
  // 裁剪框先留着、原图不动：松手后屏幕下方出「取消 / 确认裁剪」，
  // 点了确认才真裁。以前是松手直接生效、根本没有确认键，框完
  // 找不到确认，也没机会看一眼框得对不对。
  const [cropRect, setCropRect] = useState<CropRect | null>(null);
  const [adj, setAdj] = useState({ b: 100, c: 100, s: 100 });
  const [filter, setFilter] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [request, setRequest] = useState("");
  const [format, setFormat] = useState<PhotoExportFormat>("jpg");
  const [fileName, setFileName] = useState("");
  // Undo snapshots live on the server (newest 12 steps); only the counts
  // come here, so 撤销 survives reload and reopen instead of going grey.
  const [hist, setHist] = useState<{ past: number; future: number }>({ past: 0, future: 0 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const knownRef = useRef("");
  // The photo version actually on the canvas, for the 更新中 hint, and
  // a sequence guard so a slow fetch of the previous photo can never
  // land after — and overwrite — the newer one (v4.8).
  const [loadedKey, setLoadedKey] = useState("");
  const loadSeqRef = useRef(0);
  const chainRef = useRef<Promise<unknown>>(Promise.resolve());
  const dragRef = useRef<{ x: number; y: number; pts: { x: number; y: number }[] } | null>(null);
  const [draft, setDraft] = useState(0);
  // 手机拍照: in-page camera first; if this browser won't open it, the panel
  // offers the phone's own camera app (capture input) instead.
  const [camera, setCamera] = useState<"off" | "starting" | "on" | "failed">("off");
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [cameraErr, setCameraErr] = useState("");
  const cameraRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  useEffect(() => () => { streamRef.current?.getTracks().forEach((t) => t.stop()); }, []);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // 把手不许压照片：v2.8 照片右边那个「上下拖」把手挡住了照片很大一块，
  // 框选裁剪时右边那块看不见也框不了，v3.0 去掉，换成照片左右小小空白
  // 里各一个小把手（边框 8px + 页边 12px 的空条里放 18px 宽，和照片
  // 之间还留 1px，零重叠）。上下拖界面主要改成
  // 双指：两根手指点住照片上下拖，整个界面跟着走；单根手指不拖界面，
  // 留给裁剪、马赛克、局部模糊这些照片工具（照片一直 touch-none，第二根手指一落
  // 下就作废单指正在拖的框，绝不误裁，已框好等确认的裁剪框
  // 不动）。照片上面一条工具提示里还有「取消/退出」键。
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const twoFingerRef = useRef<{ lastY: number } | null>(null);
  // 小把手：单指点住上下拖，界面跟着手指一比一走；点一下往下看一截。
  const handleDragRef = useRef<{ id: number; startY: number; startScroll: number; moved: boolean } | null>(null);
  const onHandleDown = (e: RPE<HTMLButtonElement>) => {
    const el = scrollRef.current;
    if (!el) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    handleDragRef.current = { id: e.pointerId, startY: e.clientY, startScroll: el.scrollTop, moved: false };
  };
  const onHandleMove = (e: RPE<HTMLButtonElement>) => {
    const d = handleDragRef.current;
    const el = scrollRef.current;
    if (!d || !el || d.id !== e.pointerId) return;
    if (Math.abs(e.clientY - d.startY) > 4) d.moved = true;
    el.scrollTop = d.startScroll - (e.clientY - d.startY);
  };
  const onHandleUp = (e: RPE<HTMLButtonElement>) => {
    if (handleDragRef.current?.id === e.pointerId && e.type === "pointercancel") handleDragRef.current = null;
  };
  const onHandleClick = () => {
    const d = handleDragRef.current;
    handleDragRef.current = null;
    const el = scrollRef.current;
    if (!el || d?.moved) return;
    el.scrollBy({ top: Math.round(el.clientHeight * 0.72), behavior: "smooth" });
  };
  // 刚拍/刚传/刚打开的那张：图一进来就把界面拉回最上面看它，不用自己往上拖。
  const scrollTopForRef = useRef<number | null>(null);
  // 照片下面的提示词框，用户和 Muse 同一份文字：打字自动存（setPhotoPrompt），
  // Muse 在聊天里写的那句靠轮询进框；正在打的字和刚存好的字都不会被顶掉。
  const promptIdRef = useRef<number | null>(null);
  const promptAtRef = useRef(0);
  const promptDirtyRef = useRef(false);
  const promptPendingRef = useRef<{ id: number; value: string } | null>(null);
  const promptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushPrompt = async () => {
    if (promptTimerRef.current) { clearTimeout(promptTimerRef.current); promptTimerRef.current = null; }
    const pending = promptPendingRef.current;
    if (!pending) return;
    promptPendingRef.current = null;
    try {
      const r = await api.setPhotoPrompt({ id: pending.id, prompt: pending.value });
      if (promptIdRef.current === pending.id) {
        promptAtRef.current = Math.max(promptAtRef.current, r.prompt_at);
        if (!promptPendingRef.current) promptDirtyRef.current = false;
      }
    } catch {
      promptPendingRef.current ??= pending;
      setErr("提示词没存上，字还在框里，再改一下会再试。");
    }
  };
  const onPromptChange = (value: string) => {
    if (!current) return;
    setRequest(value);
    promptDirtyRef.current = true;
    promptPendingRef.current = { id: current.id, value };
    if (promptTimerRef.current) clearTimeout(promptTimerRef.current);
    promptTimerRef.current = setTimeout(() => { void flushPrompt(); }, 500);
  };
  useEffect(() => () => { void flushPrompt(); }, []);
  useEffect(() => {
    if (!current) { promptIdRef.current = null; return; }
    let server = ""; let at = 0;
    try {
      const d = JSON.parse(current.document) as Doc;
      server = d.sunnyRequest ?? ""; at = d.sunnyRequestAt ?? 0;
    } catch { /* 读不出来就按空框 */ }
    if (promptIdRef.current !== current.id) {
      void flushPrompt();
      promptIdRef.current = current.id; promptAtRef.current = at; promptDirtyRef.current = false;
      setRequest(server);
      return;
    }
    // Muse 刚写进框的那句进来；慢一步的旧轮询、和用户正在打的字，都不动。
    if (promptDirtyRef.current || at < promptAtRef.current) return;
    promptAtRef.current = at;
    setRequest((prev) => (prev === server ? prev : server));
  }, [current]);
  useEffect(() => {
    if (!base || !current || scrollTopForRef.current !== current.id) return;
    scrollTopForRef.current = null;
    scrollRef.current?.scrollTo({ top: 0 });
  }, [base, current]);

  useEffect(() => {
    if (!current?.imageUrl) return;
    const key = `${current.id}:${current.updated_at}`;
    if (knownRef.current === key) return;
    const seq = ++loadSeqRef.current;
    const counts = state.data?.history ?? { past: 0, future: 0 };
    const snapshot = current;
    // Retry a failed fetch instead of remembering the key as seen:
    // marking it before the picture arrived is how the photo area
    // stayed on the previous picture for good (v4.8). The sequence
    // guard drops any attempt a newer photo has superseded.
    const attempt = (n: number) => {
      if (loadSeqRef.current !== seq) return;
      const img = new Image();
      img.onload = () => {
        if (loadSeqRef.current !== seq) return;
        knownRef.current = key;
        setLoadedKey(key);
        const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext("2d")?.drawImage(img, 0, 0);
        setBase(c); setHist(counts); setAdj({ b: 100, c: 100, s: 100 }); setFilter(""); setCropRect(null);
        try {
          const d = JSON.parse(snapshot.document) as Doc;
          setDoc({ ...d, width: c.width, height: c.height });
        } catch { setDoc({ kind: "photo", width: c.width, height: c.height }); }
        setFileName(snapshot.title.replace(/[\\/:*?"<>|]/g, "") || "我的照片");
      };
      img.onerror = () => {
        if (loadSeqRef.current !== seq) return;
        if (n < 6) setTimeout(() => attempt(n + 1), 1200 * (n + 1));
        else setErr("最新这张照片一时读不出来，画板会继续自动重试；也可以换一张或重新上传。");
      };
      // The current picture keeps one blob key across edits and undos, so a
      // cached copy would show the wrong step: always read it fresh.
      void fetch(snapshot.imageUrl ?? "", { cache: "no-store" })
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error("photo"))))
        .then((b) => { if (loadSeqRef.current === seq) img.src = URL.createObjectURL(b); })
        .catch(() => { if (loadSeqRef.current === seq && snapshot.imageUrl) img.src = snapshot.imageUrl; });
    };
    attempt(0);
  }, [current]);

  const filterCss = `brightness(${adj.b}%) contrast(${adj.c}%) saturate(${adj.s}%) ${filter}`.trim();
  useEffect(() => {
    const c = canvasRef.current; if (!c || !base) return;
    c.width = base.width; c.height = base.height;
    const ctx = c.getContext("2d"); if (!ctx) return;
    ctx.filter = filterCss; ctx.drawImage(base, 0, 0); ctx.filter = "none";
    const d = dragRef.current;
    const paintCrop = (r: CropRect) => {
      // 框外压暗、框里原样，一眼看清确认后留下的是哪一块。
      ctx.fillStyle = "rgba(10,16,28,0.55)";
      ctx.fillRect(0, 0, base.width, r.y);
      ctx.fillRect(0, r.y + r.h, base.width, base.height - r.y - r.h);
      ctx.fillRect(0, r.y, r.x, r.h);
      ctx.fillRect(r.x + r.w, r.y, base.width - r.x - r.w, r.h);
      const lw = Math.max(3, base.width / 260);
      ctx.setLineDash([]);
      ctx.strokeStyle = "#ffffff"; ctx.lineWidth = lw * 2.2;
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = "#e4572e"; ctx.lineWidth = lw;
      ctx.strokeRect(r.x, r.y, r.w, r.h);
    };
    if (d && d.pts.length) {
      const last = d.pts[d.pts.length - 1] ?? d;
      if (tool === "crop") {
        paintCrop({ x: Math.min(d.x, last.x), y: Math.min(d.y, last.y), w: Math.abs(last.x - d.x), h: Math.abs(last.y - d.y) });
      } else if (tool !== "none") {
        ctx.strokeStyle = "#e4572e"; ctx.lineWidth = Math.max(3, base.width / 300); ctx.setLineDash([14, 10]);
        ctx.strokeRect(Math.min(d.x, last.x), Math.min(d.y, last.y), Math.abs(last.x - d.x), Math.abs(last.y - d.y));
      }
    } else if (tool === "crop" && cropRect) {
      paintCrop(cropRect);
    }
  }, [base, filterCss, draft, tool, cropRect]);

  const save = (canvas: HTMLCanvasElement, nextDoc: Doc, commitEdit = false) => {
    if (!current) return;
    const id = current.id; const enc = encodeImageCanvas(canvas);
    const full = { ...nextDoc, width: canvas.width, height: canvas.height, storedFormat: enc.stored };
    setDoc(full);
    chainRef.current = chainRef.current.then(async () => {
      try {
        const r = await api.autosavePhoto({ id, document: JSON.stringify(full), imageBase64: enc.imageBase64, mimeType: enc.mimeType, commit: commitEdit });
        knownRef.current = `${id}:${r.saved_at}`; setLoadedKey(`${id}:${r.saved_at}`); setHist(r.history); noteLink(r.link); setMsg("已自动保存，Sunny 能看到最新样子");
      } catch { setErr("自动保存没成功，照片还在屏幕上，再改一下或重新打开会再试。"); }
    });
  };
  const commit = (canvas: HTMLCanvasElement, label: string) => {
    if (!base || !doc) return;
    // Optimistic count; the save response carries the server's real one.
    setHist((h) => ({ past: Math.min(12, h.past + 1), future: 0 }));
    setBase(canvas); setAdj({ b: 100, c: 100, s: 100 }); setFilter(""); setCropRect(null);
    save(canvas, { ...doc, editLog: [...(doc.editLog ?? []).slice(-39), label], sunnyStatus: doc.sunnyStatus === "pending" ? "pending" : "idle" }, true);
  };
  const undoRedo = (dir: "undo" | "redo") => {
    if (!current || (dir === "undo" ? !hist.past : !hist.future)) return;
    const id = current.id;
    // Through the save chain: an edit still uploading lands first, so the
    // step walks the real history, never a stale one.
    chainRef.current = chainRef.current.then(async () => {
      try {
        const r = await api.photoHistoryStep({ id, dir });
        setHist(r.history); noteLink(r.link);
        if (!r.ok) return;
        knownRef.current = "";
        await qc.invalidateQueries({ queryKey: ["photo"] });
        setMsg(dir === "undo" ? "撤销了一步，点重做能回来" : "重做了一步");
      } catch { setErr("这一步没走成，照片还是现在的样子，再试一次。"); }
    });
  };
  const shotTitle = () => {
    const d = new Date();
    return `手机拍照 ${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };
  const upload = async (file: File, fromCamera = false) => {
    setBusy(fromCamera ? "正在把刚拍的照片放进照片区…" : "正在读照片并转换格式…"); setErr(""); setMsg("");
    try {
      const c = await decodeImageFile(file); const enc = encodeImageCanvas(c);
      const ext = ((file.name.split(".").pop() ?? "").toUpperCase() || file.type.split("/")[1]?.toUpperCase() || "图片");
      const d: Doc = { kind: "photo", width: c.width, height: c.height, originalName: file.name, originalFormat: ext, storedFormat: enc.stored, editLog: fromCamera ? ["手机拍照"] : [], sunnyStatus: "idle" };
      const saved = await api.uploadPhoto({ title: fromCamera ? shotTitle() : (file.name.replace(/\.[^.]+$/, "") || "我的照片").slice(0, 80), document: JSON.stringify(d), imageBase64: enc.imageBase64, mimeType: enc.mimeType });
      noteLink(saved.link); knownRef.current = ""; scrollTopForRef.current = saved.photo.id; scrollRef.current?.scrollTo({ top: 0 });
      await qc.invalidateQueries({ queryKey: ["photo"] }); void qc.invalidateQueries({ queryKey: ["drawings"] });
      setMsg(fromCamera ? "拍好了，先放在临时文件夹（7 天后删除，想长留就收藏或移到项目文件夹），已进照片区：不满意点照片下面的删除键，先删进临时文件夹这个垃圾桶、还能找回；也可以直接用下面的工具编辑，或直接跟 Sunny 说想怎么改"
        : ext === "GIF" ? "GIF 已转成静图（取第一帧）。直接跟 Sunny 说想怎么改就行"
        : `${ext} 已上传${enc.stored !== ext ? `，转成 ${enc.stored} 保存` : ""}。直接跟 Sunny 说想怎么改就行`);
    } catch (e) { setErr(e instanceof Error ? e.message : "照片没传上来，请再试一次。"); }
    finally { setBusy(""); }
  };
  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null;
    if (cameraRef.current) cameraRef.current.srcObject = null;
    setCamera("off"); setCameraErr("");
  };
  const startCamera = async (nextFacing: "environment" | "user" = facing) => {
    setErr(""); setMsg(""); setCameraErr(""); setFacing(nextFacing); setCamera("starting");
    streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("unsupported");
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: nextFacing }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false,
      });
      const v = cameraRef.current;
      if (!v) { stream.getTracks().forEach((t) => t.stop()); throw new Error("no preview"); }
      streamRef.current = stream; v.srcObject = stream; await v.play();
      setCamera("on");
    } catch (e) {
      streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null;
      setCamera("failed");
      setCameraErr(e instanceof DOMException && e.name === "NotAllowedError"
        ? "摄像头权限没给：允许摄像头权限后再点「手机拍照」，或者用下面的「手机自带相机」拍。"
        : "这里的摄像头没打开（这个浏览器不支持，或这台设备没有摄像头）。可以用下面的「手机自带相机」拍，或上传照片。");
    }
  };
  const takePhoto = async () => {
    const v = cameraRef.current;
    if (!v || !v.videoWidth) { setCameraErr("画面还没出来，等一下再拍。"); return; }
    setBusy("正在把刚拍的照片放进照片区…"); setErr(""); setMsg("");
    try {
      const scale = Math.min(1, 2048 / Math.max(v.videoWidth, v.videoHeight));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(v.videoWidth * scale)); c.height = Math.max(1, Math.round(v.videoHeight * scale));
      c.getContext("2d")?.drawImage(v, 0, 0, c.width, c.height);
      const enc = encodeImageCanvas(c);
      const d: Doc = { kind: "photo", width: c.width, height: c.height, originalFormat: "手机摄像头", storedFormat: enc.stored, editLog: ["手机拍照"], sunnyStatus: "idle" };
      const saved = await api.uploadPhoto({ title: shotTitle(), document: JSON.stringify(d), imageBase64: enc.imageBase64, mimeType: enc.mimeType });
      noteLink(saved.link); knownRef.current = ""; scrollTopForRef.current = saved.photo.id; stopCamera(); scrollRef.current?.scrollTo({ top: 0 });
      await qc.invalidateQueries({ queryKey: ["photo"] }); void qc.invalidateQueries({ queryKey: ["drawings"] });
      setMsg("拍好了，先放在临时文件夹（7 天后删除，想长留就收藏或移到项目文件夹），已进照片区：不满意点照片下面的删除键，先删进临时文件夹这个垃圾桶、还能找回；也可以直接用下面的工具编辑，或直接跟 Sunny 说想怎么改");
    } catch { setErr("这张没存上，摄像头还开着，再拍一次。"); }
    finally { setBusy(""); }
  };
  const transform = (label: string, fn: (c: HTMLCanvasElement) => HTMLCanvasElement) => { if (base) commit(fn(base), label); };
  const rotate = (deg: 90 | -90) => transform(`旋转 ${deg}°`, (b) => {
    const c = document.createElement("canvas"); c.width = b.height; c.height = b.width;
    const x = c.getContext("2d"); if (x) { x.translate(c.width / 2, c.height / 2); x.rotate(deg * Math.PI / 180); x.drawImage(b, -b.width / 2, -b.height / 2); }
    return c;
  });
  const flip = (horiz: boolean) => transform(horiz ? "左右翻转" : "上下翻转", (b) => {
    const c = clone(b); const x = c.getContext("2d");
    if (x) { x.clearRect(0, 0, c.width, c.height); x.translate(horiz ? c.width : 0, horiz ? 0 : c.height); x.scale(horiz ? -1 : 1, horiz ? 1 : -1); x.drawImage(b, 0, 0); }
    return c;
  });
  const applyAdjust = () => transform(filter ? "调色和滤镜" : "亮度/对比度/饱和度", (b) => {
    const c = document.createElement("canvas"); c.width = b.width; c.height = b.height;
    const x = c.getContext("2d"); if (x) { x.filter = filterCss; x.drawImage(b, 0, 0); } return c;
  });
  const point = (e: RPE<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const w = base?.width ?? 1, h = base?.height ?? 1;
    return {
      x: Math.max(0, Math.min(w, (e.clientX - r.left) / r.width * w)),
      y: Math.max(0, Math.min(h, (e.clientY - r.top) / r.height * h)),
    };
  };
  const twoFingerY = () => {
    const pts = [...pointersRef.current.values()].slice(0, 2);
    return pts.length ? pts.reduce((a, q) => a + q.y, 0) / pts.length : 0;
  };
  const onDown = (e: RPE<HTMLCanvasElement>) => {
    if (!base) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size >= 2) {
      // 双指点住照片 = 上下拖整个界面。单指正在拖的框一律作废
      // （已框好等确认的裁剪框留着），剩下的手指也不会接着操作。
      dragRef.current = null;
      twoFingerRef.current = { lastY: twoFingerY() };
      setDraft((v) => v + 1);
      return;
    }
    // 单根手指只给功能用，绝不拖界面；没选工具就什么都不做。
    if (tool === "none") return;
    const p = point(e);
    dragRef.current = { ...p, pts: [p] }; setDraft((v) => v + 1);
  };
  const onMove = (e: RPE<HTMLCanvasElement>) => {
    if (pointersRef.current.has(e.pointerId))
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const two = twoFingerRef.current;
    if (two && pointersRef.current.size >= 2) {
      const el = scrollRef.current;
      const y = twoFingerY();
      if (el) el.scrollTop -= y - two.lastY;
      two.lastY = y;
      return;
    }
    if (dragRef.current && pointersRef.current.size === 1) {
      dragRef.current.pts.push(point(e)); setDraft((v) => v + 1);
    }
  };
  const onUp = (e?: RPE<HTMLCanvasElement>) => {
    if (e) pointersRef.current.delete(e.pointerId);
    if (twoFingerRef.current) {
      // 双指拖界面中松手：不提交任何工具操作；手指少于两根就结束，
      // 还按着的那根也不会变成框选。
      if (pointersRef.current.size < 2) twoFingerRef.current = null;
      else twoFingerRef.current.lastY = twoFingerY();
      dragRef.current = null; setDraft((v) => v + 1);
      return;
    }
    const d = dragRef.current; dragRef.current = null; setDraft((v) => v + 1);
    if (!d || !base) return;
    if (e?.type === "pointercancel" && tool === "crop") return;
    const last = d.pts[d.pts.length - 1] ?? d;
    const x0 = Math.max(0, Math.min(d.x, last.x)), y0 = Math.max(0, Math.min(d.y, last.y));
    const w = Math.min(base.width - x0, Math.abs(last.x - d.x)), h = Math.min(base.height - y0, Math.abs(last.y - d.y));
    if (w < 12 || h < 12) { if (tool !== "crop") setMsg("按住拖出一个框再松手"); return; }
    if (tool === "crop") {
      // 松手不裁：框留着，下面出「取消 / 确认裁剪」，确认了才真裁。
      setCropRect({ x: x0, y: y0, w, h }); setErr(""); return;
    }
    const c = clone(base); const x = c.getContext("2d"); if (!x) return;
    if (tool === "mosaic") {
      const small = document.createElement("canvas"); small.width = Math.max(2, Math.round(w / 24)); small.height = Math.max(2, Math.round(h / 24));
      small.getContext("2d")?.drawImage(base, x0, y0, w, h, 0, 0, small.width, small.height);
      x.imageSmoothingEnabled = false; x.drawImage(small, x0, y0, w, h); commit(c, "局部马赛克");
    } else if (tool === "blur") {
      x.save(); x.beginPath(); x.rect(x0, y0, w, h); x.clip(); x.filter = `blur(${Math.max(8, base.width / 90)}px)`; x.drawImage(base, 0, 0); x.restore();
      commit(c, "局部模糊");
    }
  };
  const confirmCrop = () => {
    if (!base || !cropRect) return;
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(cropRect.w)); c.height = Math.max(1, Math.round(cropRect.h));
    c.getContext("2d")?.drawImage(base, cropRect.x, cropRect.y, cropRect.w, cropRect.h, 0, 0, c.width, c.height);
    setTool("none");
    commit(c, "裁剪");
    setMsg("裁剪好了，已自动保存；裁错了点下面的「撤销」能回来");
    scrollRef.current?.scrollTo({ top: 0 });
  };
  const cancelCrop = () => { setCropRect(null); setTool("none"); setMsg("裁剪取消了，照片没动"); };
  const chooseTool = (t: Tool) => {
    setCropRect(null);
    if (tool === t) { setTool("none"); return; }
    setTool(t);
    // 工具键在照片下面很远：点完直接回到照片（照片上面就是提示和退出键），
    // 省得自己再往上拖找。
    scrollRef.current?.scrollTo({ top: 0 });
  };
  const download = async (how: "download" | "share") => {
    if (!base) return; setBusy("正在做文件…"); setErr("");
    try {
      const made = await makePhotoExport(base, format);
      const name = `${fileName.trim().replace(/[\\/:*?"<>|]/g, "") || "我的照片"}.${made.ext}`;
      if (how === "share") {
        const f = new File([made.blob], name, { type: made.blob.type });
        if (navigator.canShare?.({ files: [f] })) { await navigator.share({ files: [f], title: name }); setMsg(made.fallback ?? `${name} 已经分享出去了`); return; }
      }
      const url = URL.createObjectURL(made.blob); const a = document.createElement("a");
      a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 4000);
      setMsg(made.fallback ? `${made.fallback}，已下载 ${name}` : `已下载 ${name} 到本地`);
    } catch (e) { setErr(e instanceof Error ? e.message : "文件没做出来，请再试一次。"); }
    finally { setBusy(""); }
  };
  const askSunny = async () => {
    if (!current || !request.trim()) { setErr("先在提示词框里写一句想怎么改，或者直接在聊天里说话。"); return; }
    setBusy("正在发给 Muse…"); setErr("");
    try {
      await flushPrompt();
      await chainRef.current;
      const r = await api.requestPhotoEdit({ id: current.id, prompt: request.trim() });
      if (doc) setDoc({ ...doc, sunnyRequest: request.trim(), sunnyStatus: r.status });
      knownRef.current = ""; await qc.invalidateQueries({ queryKey: ["photo"] });
      setMsg(r.ok ? "Muse 正在改这张照片，改好会自己显示在最上面" : "改图任务没发出去，请再试一次");
    } catch { setErr("改图任务没发出去，请再试一次。"); } finally { setBusy(""); }
  };

  // 随手删：拍的画面不满意就点删除，但临时文件夹是垃圾桶——整张原样
  // 放进去标上已删除，后面拍的还不如这张，能去临时文件夹点开找回；
  // 默认 7 天没提走才真删。先等正在自动保存的写完再删。
  const deleteCurrent = async () => {
    if (!current) return;
    setErr("");
    if (promptPendingRef.current?.id === current.id) { promptPendingRef.current = null; promptDirtyRef.current = false; }
    try {
      await chainRef.current;
      const r = await api.deleteDrawing({ id: current.id });
      knownRef.current = ""; setBase(null); setDoc(null);
      setHist({ past: 0, future: 0 }); setTool("none"); setCropRect(null);
      await qc.invalidateQueries({ queryKey: ["photo"] }); void qc.invalidateQueries({ queryKey: ["drawings"] });
      setMsg(`这张删进临时文件夹（垃圾桶）了。后面拍的不如它，还能去素材管理临时文件夹点开找回；${trashDaysText(r.retention_days)}。`);
    } catch { setErr("这张没删掉，请再试一次。"); }
  };

  // 顺序：有照片先照片（内容最上面，没照片什么都不显示、不占空白），
  // 照片下面先拍摄信息和删除键，接着照片和涂画联动开关，再提示词框，下面才是功能，说明在最下面。
  return (
    <div ref={scrollRef} className="h-full overflow-y-auto pb-safe">
      <div className="mx-auto max-w-3xl px-3 py-3">
        {current && base && doc && (
          <>
            {/* 双指点住照片上下拖整个界面，单指只给功能用；小把手在
                照片左右的小空白里，照片上不浮任何东西挡内容，提示和
                「取消/退出」键在照片上面单独一条里。 */}
            {tool !== "none" && !cropRect && (
              <div className="mb-2 flex items-center gap-2 rounded-2xl bg-[#1b2537] px-3.5 py-2 text-white dark:bg-[#eef2f8] dark:text-[#1b2537]">
                <p role="status" className="min-w-0 flex-1 text-sm font-bold leading-6">
                  {tool === "crop" ? "裁剪：在照片上按住拖出要保留的框，松手后点下面的「确认裁剪」"
                    : tool === "mosaic" ? "马赛克：在照片上按住拖出一个框，松手就生效"
                    : "局部模糊：在照片上按住拖出一个框，松手就生效"}。双指点住照片可上下拖界面
                </p>
                <button type="button" aria-label={tool === "crop" ? "取消裁剪工具" : "退出编辑工具"}
                  onClick={() => { setCropRect(null); setTool("none"); }}
                  className="h-10 shrink-0 rounded-xl bg-white/15 px-3.5 text-sm font-bold dark:bg-[#1b2537]/10">
                  {tool === "crop" ? "取消" : "退出"}
                </button>
              </div>
            )}
            {loadedKey !== `${current.id}:${current.updated_at}` && (
              <p role="status" className="mb-2 rounded-xl bg-[var(--surface)] px-3 py-2 text-sm font-bold">正在更新到最新照片…</p>
            )}
            <div className="relative rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-2">
            <canvas ref={canvasRef} aria-label="当前照片" role="application"
              className="h-auto w-full touch-none rounded-lg bg-white"
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp} onPointerCancel={onUp} />
            {/* 左右小把手各在照片两边小小空白的正中央：空条是边框内
                8px + 页边 12px，把手 18px 宽正好居中（两边各留 1px），
                上下也在空白正中央；上下箭头加防滑纹，一看就是拖拽的。
                不覆盖照片内容区，裁剪框能框到最左最右边。 */}
            {([["左边", "-left-[11px]"], ["右边", "-right-[11px]"]] as const).map(([side, pos]) => (
            <button key={side} type="button" aria-label={`${side}小拖动把手：点住上下拖整个界面；点一下往下看一截`}
              className={`absolute ${pos} top-1/2 z-10 flex h-[84px] w-[18px] -translate-y-1/2 touch-none select-none flex-col items-center justify-center gap-1.5 rounded-full bg-[#1b2537] text-white shadow dark:bg-[#eef2f8] dark:text-[#1b2537]`}
              style={{ cursor: "grab" }}
              onPointerDown={onHandleDown} onPointerMove={onHandleMove}
              onPointerUp={onHandleUp} onPointerCancel={onHandleUp} onClick={onHandleClick}>
              <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 15 7-7 7 7" /></svg>
              <span className="flex flex-col gap-[3px]" aria-hidden="true">
                <span className="h-[3px] w-[8px] rounded-full bg-current opacity-70" />
                <span className="h-[3px] w-[8px] rounded-full bg-current opacity-70" />
                <span className="h-[3px] w-[8px] rounded-full bg-current opacity-70" />
              </span>
              <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 9 7 7 7-7" /></svg>
            </button>
            ))}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-sm font-bold">{current.favorite ? "★ " : ""}{current.title}
                <span className="ml-2 font-semibold text-[var(--dim)]">{base.width}×{base.height}{doc.originalFormat ? ` · 原图 ${doc.originalFormat}` : ""}{current.origin === "sunny" ? " · Sunny 改后版" : ""}</span></p>
              <DeleteButton key={current.id} label={`删除这张照片${current.favorite ? "（已收藏）" : ""}`}
                onDelete={deleteCurrent} />
            </div>
            {current.note && <p className="mt-0.5 text-sm text-[var(--dim)]">{current.note}</p>}
            <PhotoLinkPanel on={photoLink} busy={photoLinkBusy} message={photoLinkMessage} layers={sketchLayers} layerId={photoLinkLayerId} onToggle={onTogglePhotoLink} onLayerChange={onPhotoLinkLayerChange} onOpenTemp={onOpenTemp} />
            <div className="mt-3 rounded-2xl bg-[var(--surface)] p-3">
              <h3 className="text-sm font-bold">跟 Muse 说怎么改</h3>
            {doc.sunnyStatus === "pending" && <p role="status" className="mt-2 rounded-xl bg-[var(--bg)] px-3 py-2.5 text-sm font-bold">Muse 正在改这张照片，改好会自己显示在最上面。</p>}
            {doc.sunnyStatus === "failed" && doc.sunnyError && <p role="alert" className="mt-2 rounded-xl bg-[var(--bg)] px-3 py-2.5 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{doc.sunnyError}</p>}
              <textarea aria-label="针对这张照片的提示词" value={request} rows={2} {...FIELDS.setPhotoPrompt.prompt}
                placeholder="比如：把背景换成海边，人不要变；或者直接在聊天里说话"
                onChange={(e) => onPromptChange(e.target.value)} onBlur={() => void flushPrompt()}
                className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base" />
              <button type="button" disabled={!!busy || doc.sunnyStatus === "pending"} onClick={() => void askSunny()}
                className="mt-2 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">
                {doc.sunnyStatus === "pending" ? "Muse 正在改…" : "让 Muse 按这句改"}
              </button>
            </div>
          </>
        )}
        {current && !(base && doc) && (
          <p role="status" className="mb-2 rounded-xl bg-[var(--surface)] px-3 py-2 text-sm font-bold">正在打开最新照片…</p>
        )}
        {!(current && base && doc) && (
          <div className="mb-3 [&>div]:mt-0">
            <PhotoLinkPanel on={photoLink} busy={photoLinkBusy} message={photoLinkMessage} layers={sketchLayers} layerId={photoLinkLayerId} onToggle={onTogglePhotoLink} onLayerChange={onPhotoLinkLayerChange} onOpenTemp={onOpenTemp} />
          </div>
        )}
        <div className={`flex flex-wrap items-center justify-end gap-2 ${current && base && doc ? "mt-3" : ""}`}>
          <button type="button" disabled={camera === "starting" || camera === "on" || !!busy}
            onClick={() => void startCamera()}
            className="h-11 rounded-xl bg-[var(--accent)] px-4 text-base font-bold text-[var(--on-accent)] disabled:opacity-50">
            {camera === "starting" ? "正在打开摄像头…" : camera === "on" ? "摄像头已打开" : "手机拍照"}
          </button>
          <label className="flex h-11 cursor-pointer items-center rounded-xl bg-[#1b2537] px-4 text-base font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]">
            上传照片
            <input type="file" aria-label="上传照片" className="sr-only"
              accept="image/*,.heic,.heif,.bmp,.svg,.gif,.webp,.avif,.tif,.tiff"
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) { stopCamera(); void upload(f); } }} />
          </label>
        </div>
        {camera !== "off" && (
          <div className="mt-3 rounded-2xl bg-[var(--surface)] p-3">
            {(camera === "starting" || camera === "on") && (
              <>
                <video ref={cameraRef} playsInline muted autoPlay aria-label="手机摄像头预览"
                  className="max-h-[62vh] w-full rounded-xl bg-black object-contain" />
                {camera === "starting" && <p role="status" className="mt-2 text-sm font-semibold">正在打开摄像头…如果手机问权限，点允许。</p>}
                {cameraErr && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{cameraErr}</p>}
                <button type="button" disabled={camera !== "on" || !!busy} onClick={() => void takePhoto()}
                  className="mt-3 h-14 w-full rounded-2xl bg-[var(--accent)] text-lg font-bold text-[var(--on-accent)] disabled:opacity-50">
                  拍照
                </button>
                <div className="mt-2 grid grid-cols-2 gap-1.5">
                  <button type="button" className={`${btn} h-11`} disabled={camera !== "on" || !!busy}
                    onClick={() => void startCamera(facing === "environment" ? "user" : "environment")}>
                    {facing === "environment" ? "换前置摄像头" : "换后置摄像头"}
                  </button>
                  <button type="button" className={`${btn} h-11`} onClick={stopCamera}>取消</button>
                </div>
              </>
            )}
            {camera === "failed" && (
              <>
                <p role="alert" className="text-sm font-semibold leading-6 text-[#c62f2f] dark:text-[#ff8a8a]">{cameraErr}</p>
                <label className="mt-3 flex h-12 cursor-pointer items-center justify-center rounded-xl bg-[var(--accent)] px-4 text-base font-bold text-[var(--on-accent)]">
                  手机自带相机拍照
                  <input type="file" aria-label="手机自带相机拍照" className="sr-only" accept="image/*" capture="environment"
                    onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) { stopCamera(); void upload(f, true); } }} />
                </label>
                <button type="button" className={`${btn} mt-2 h-11 w-full`} onClick={stopCamera}>关闭</button>
              </>
            )}
          </div>
        )}
        {busy && <p role="status" className="mt-2 text-sm font-bold">{busy}</p>}
        {msg && <p role="status" className="mt-2 text-sm font-semibold">{msg}</p>}
        {err && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{err}</p>}
        {current && base && doc && (
          <>
            <h3 className="mt-4 text-sm font-bold text-[var(--dim)]">自己编辑</h3>
            <button type="button" disabled={photoLinkBusy} onClick={() => onEditInSketch(current.id)}
              className="mt-1.5 h-12 w-full rounded-xl bg-[#1b2537] text-base font-bold text-white disabled:opacity-50 dark:bg-[#eef2f8] dark:text-[#1b2537]">
              去涂画区编辑当前照片
            </button>
            <p className="mt-1.5 text-sm leading-6 text-[var(--dim)]">
              画线、形状、文字、橡皮都在涂画区用，不在照片区重复放一套。照片会进联动开关那里选的图层（默认底图、最底下）；涂画的笔画留在涂画图层里，不改照片区原图，切回照片区看不到那些笔画。照片区这里只留照片本身的裁剪、旋转、翻转、马赛克、局部模糊和调色。
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {([["crop", "裁剪"], ["mosaic", "马赛克"], ["blur", "局部模糊"]] as [Tool, string][]).map(([t, l]) => (
                <button key={t} type="button" aria-pressed={tool === t} className={chip(tool === t)} onClick={() => chooseTool(t)}>{l}</button>
              ))}
              <button type="button" className={btn} onClick={() => rotate(-90)}>左转</button>
              <button type="button" className={btn} onClick={() => rotate(90)}>右转</button>
              <button type="button" className={btn} onClick={() => flip(true)}>左右翻转</button>
              <button type="button" className={btn} onClick={() => flip(false)}>上下翻转</button>
              <button type="button" className={btn} disabled={!hist.past} onClick={() => undoRedo("undo")}>撤销</button>
              <button type="button" className={btn} disabled={!hist.future} onClick={() => undoRedo("redo")}>重做</button>
            </div>
            {tool !== "none" && <p className="mt-1 text-xs text-[var(--dim)]">{tool === "crop" ? "界面会回到照片：在照片上按住拖出要保留的框，松手后屏幕下方出现「取消」和「确认裁剪」，点了确认才真裁；不满意直接重新拖一个框。" : "在照片上按住拖出一个框，松手就生效。"}</p>}
            <div className="mt-3 space-y-2 rounded-2xl bg-[var(--surface)] p-3">
              {([["b", "亮度"], ["c", "对比度"], ["s", "饱和度"]] as ["b" | "c" | "s", string][]).map(([k, l]) => (
                <label key={k} className="flex items-center gap-2 text-sm font-bold">
                  <span className="w-16">{l}</span>
                  <input type="range" aria-label={l} min={30} max={200} value={adj[k]} className="min-w-0 flex-1"
                    onChange={(e) => setAdj({ ...adj, [k]: Number(e.target.value) })} />
                  <span className="w-10 text-right text-[var(--dim)]">{adj[k]}%</span>
                </label>
              ))}
              <div className="flex flex-wrap gap-1.5" aria-label="滤镜">
                {FILTERS.map(([l, v]) => <button key={l} type="button" aria-pressed={filter === v} className={chip(filter === v)} onClick={() => setFilter(v)}>{l}</button>)}
              </div>
              <button type="button" className="h-11 w-full rounded-xl bg-[#1b2537] text-base font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" onClick={applyAdjust}>应用调色 / 滤镜</button>
            </div>
            <div className="mt-3 rounded-2xl bg-[var(--surface)] p-3">
              <h3 className="text-base font-bold">下载到本地</h3>
              <div className="mt-1.5 flex flex-wrap gap-1.5" aria-label="照片导出格式">
                {FORMATS.map(([v, l]) => <button key={v} type="button" aria-label={`导出 ${l}`} aria-pressed={format === v} className={chip(format === v)} onClick={() => setFormat(v)}>{l}</button>)}
              </div>
              <p className="mt-1 text-xs leading-5 text-[var(--dim)]">HEIC 浏览器真编码不出来，会明确改成 JPG；AVIF/WebP 不支持时改成 PNG 并告诉你。SVG 是把照片嵌进 SVG。</p>
              <label className="mt-2 block text-xs font-bold text-[var(--dim)]" htmlFor="photo-name">文件名</label>
              <input id="photo-name" value={fileName} maxLength={80} onChange={(e) => setFileName(e.target.value)}
                className="mt-1 h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base" />
              <button type="button" disabled={!!busy} onClick={() => void download("download")}
                className="mt-3 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">下载到本地（{format.toUpperCase()}）</button>
              <div className="mt-2 grid grid-cols-3 gap-1.5">
                <button type="button" className={`${btn} h-11`} onClick={() => void download("share")}>分享</button>
                <button type="button" className={`${btn} h-11`} onClick={() => onVideo(current.id)}>送到视频区</button>
                <button type="button" className={`${btn} h-11`} onClick={() => onTrace(current.id)}>涂画描摹</button>
              </div>
            </div>
            {(state.data?.photos.length ?? 0) > 1 && (
              <>
                <h3 className="mt-4 text-sm font-bold text-[var(--dim)]">照片和版本</h3>
                <div className="mt-1.5 grid grid-cols-4 gap-1.5 pb-4 sm:grid-cols-6">
                  {state.data?.photos.map((p) => (
                    <button key={p.id} type="button" aria-label={`打开 ${p.title}`} aria-pressed={p.id === current.id}
                      className={`overflow-hidden rounded-lg border-2 bg-white ${p.id === current.id ? "border-[#e4572e]" : "border-[var(--border)]"}`}
                      onClick={() => { scrollTopForRef.current = p.id; void api.openPhoto({ id: p.id }).then((r) => { noteLink(r.link); knownRef.current = ""; return qc.invalidateQueries({ queryKey: ["photo"] }); }); }}>
                      {p.imageUrl && <img src={p.imageUrl} alt="" className="aspect-square w-full object-cover" />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </>
        )}
        {/* 说明只是说明文字，放在所有功能的最下面，往下拖就能看到。 */}
        <p className="mt-5 pb-4 text-sm leading-6 text-[var(--dim)]">有照片时，照片就在照片区内容的最上面，拍照或上传完直接看到，不用往上拖；没有照片时上面什么都不显示、不占空白，直接是功能。照片下面先是这张照片的拍摄信息和删除键（没照片就不显示），接着是针对这张照片的提示词框：你可以在框里写想怎么改（比如“把背景路人去掉”“调亮一点”），写了自动保存，Muse 能看到；也可以在聊天里跟 Muse 说，让它把一句话放进框里或改你写的那句，你能看到、也能接着改。点「让 Muse 按这句改」，Muse 读当前照片按这句改好写回这里，原图不动；也可以直接在聊天里说话提要求，或自己用上面的工具编辑。拍摄信息下面是「照片和涂画联动」开关（只放在照片区，涂画区不放联动开关；和 AI图单向联动二选一、默认都关着）：关着时拍照、上传、打开别的照片、改照片都不会动涂画区，已经放在涂画里的那张也停在原来的样子；开关那里还能选照片联动到涂画的图层，默认底图（最底下），也可以选当前涂画的其他已有图层——联动只换选中的那个图层，其他图层包括底图都保留不动，描摹会把所选图层调成半透明；联动开着时改图层，当前照片也会按新图层直接联动。开着时当前照片会导到所选图层，新拍、上传、打开的照片和 Muse 改好的新版也一样；不用弹窗确认：只换选中的那个图层，其他图层包括底图都保留不动。改已经在所选图层里的同一张，那一层跟着变、笔画不动。照片区不再重复放涂画标注、加文字这些编辑工具：点「去涂画区编辑当前照片」，画线、形状、文字、橡皮都在涂画区用；涂画笔画留在涂画图层里，不改照片区原图，切回照片区看不到那些笔画。这里只留照片本身的裁剪、旋转、翻转、马赛克、局部模糊和调色。新照片换掉选中图层原来的内容时，只把那一层旧内容单独放进素材管理的临时文件夹（标题带图层名和「联动前」，默认七天），不把整幅涂画扔进去；其他图层包括底图都留在原作品里，期限内点开关下面的「去临时文件夹选回来」能找到那一层，原作品点撤销也能退回联动前，提到其他文件夹或收藏就长留。裁剪是这样：点「裁剪」界面自己回到照片，在照片上按住拖出要保留的框，松手后框外压暗、屏幕下方出现「取消」和「确认裁剪」，点了「确认裁剪」才真裁，确认前原图不动，不满意直接重新拖一个框，裁错了还能撤销。照片右边以前有个「上下拖」把手，挡住了照片很大一块、框选裁剪都受影响，现在去掉了：上下拖界面用双指：两根手指点住照片上下拖，整个界面就跟着走，下面的拍摄信息、提示词框和功能都拉得出来，向下拖回来；单根手指不拖界面，留给裁剪、马赛克、局部模糊这些照片工具——选没选工具都一样，第二根手指一落下，单指正在拖的框就作废、不会误裁（已经框好等确认的裁剪框不动）。照片左右两边的小小空白正中央各有一个小拖动把手（深色小圆条、上下箭头加防滑纹，一看就是用来拖拽的），单指点住哪个都能上下拖界面、点一下往下看一截；它们只占边框和页边的空条，一点不挡照片，裁剪框能一直框到照片最左最右边。整张照片没有任何东西浮在上面挡内容，工具提示在照片上面单独一条里，条里有「取消」或「退出」键。删除也不是马上销毁：临时文件夹就是垃圾桶，这里点了「删除这张照片」，整张原样放进素材管理的临时文件夹、标上已删除——比如拍了一张觉得不合适删掉，后面拍的效果又不好、还不如第一张，就去临时文件夹把之前点了删除的那张点开找回来，也可以提到其他文件夹或收藏；七天不把这些内容提到其他文件夹、也没找回，就自动删除（期限在设置里改过就按实际天数）。所有区删除的内容都一样先进这个垃圾桶。点「手机拍照」直接调手机摄像头拍一张，也可以从相册上传。支持 JPG/JPEG、PNG、WebP、GIF、BMP、SVG、AVIF，能解的 HEIC/HEIF 自动转换，读不了会明确告诉你。</p>
        {current && base && doc && tool === "crop" && cropRect && (
          <div className="fixed inset-x-0 bottom-0 z-40 px-3 pb-safe">
            <div className="mx-auto mb-3 max-w-3xl rounded-2xl bg-[#1b2537] p-3 text-white shadow-[0_10px_36px_rgba(10,16,28,0.45)]">
              <p role="status" className="text-sm font-bold leading-6">
                框好了（{Math.round(cropRect.w)}×{Math.round(cropRect.h)}），框外压暗的就是要去掉的。点「确认裁剪」才真裁；不满意直接在照片上重新拖一个框。
              </p>
              <div className="mt-2 grid grid-cols-[1fr_2fr] gap-2">
                <button type="button" aria-label="取消裁剪" onClick={cancelCrop}
                  className="h-12 rounded-xl bg-white/15 text-base font-bold text-white">取消</button>
                <button type="button" aria-label="确认裁剪" onClick={confirmCrop}
                  className="h-12 rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)]">确认裁剪</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
