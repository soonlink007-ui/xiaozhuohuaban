import { useEffect, useRef, useState } from "react";
import { bytesToBase64 } from "@hatch/space-sdk/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiResponse } from "./api";
import { api } from "./api";
import { DeleteButton, trashDaysText } from "./DeleteButton";

type LiveFrames = ApiResponse<typeof api, "listLiveFrames">;
type PhotoLinkResult = ApiResponse<typeof api, "putPhotoOnSketch">["link"];
const clock = (iso: string) => new Date(iso).toLocaleTimeString("zh-CN", { hour12: false });
const btn = "rounded-lg bg-[var(--bg)] px-3 py-2 text-sm font-bold text-[var(--text)] disabled:opacity-40";
const chip = (on: boolean) => `rounded-lg px-3 py-2 text-sm font-bold ${on ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`;
async function toBase64(blob: Blob): Promise<string> { return bytesToBase64(new Uint8Array(await blob.arrayBuffer())); }
function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob); const a = document.createElement("a");
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** 视频只给视频格式：MP4 / WebM，哪种这台设备的浏览器真能录就给哪种。
 *  JPG / PNG 是图片格式，只出现在「图片帧」那一组，不混进视频里。 */
type VideoFormat = { ext: "mp4" | "webm"; label: string; mime: string };
function supportedVideoFormats(): VideoFormat[] {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return [];
  const out: VideoFormat[] = [];
  if (MediaRecorder.isTypeSupported("video/mp4")) out.push({ ext: "mp4", label: "MP4", mime: "video/mp4" });
  const webm = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
    .find((t) => MediaRecorder.isTypeSupported(t));
  if (webm) out.push({ ext: "webm", label: "WebM", mime: webm });
  return out;
}

export function LiveVideo({ onCapturing, onGoPhoto, onGoVideo, onPhotoLinkResult }: {
  onCapturing: (on: boolean) => void; onGoPhoto: () => void; onGoVideo: () => void;
  onPhotoLinkResult: (link: PhotoLinkResult) => void;
}) {
  const qc = useQueryClient();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [frame, setFrame] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [placing, setPlacing] = useState(false);
  const sendingRef = useRef(false);
  const previewRef = useRef<HTMLDivElement | null>(null);
  // 临时文件夹里保留的帧（最旧到最新），捕捉时每存一帧就地更新。
  const framesQuery = useQuery({
    queryKey: ["live-frames"], queryFn: () => api.listLiveFrames({}), refetchInterval: 5000,
  });
  const frames = framesQuery.data?.frames ?? [];
  const latest = frames[frames.length - 1];
  const preview = frames.find((f) => f.id === selectedId) ?? latest;
  const [clip, setClip] = useState<{ blob: Blob; url: string; ext: string } | null>(null);
  const [msg, setMsg] = useState(""); const [err, setErr] = useState("");
  const [fileName, setFileName] = useState("实时捕捉");
  // 两组格式分开：图片帧是 JPG/PNG，录的视频是 MP4/WebM，互不混。
  const [frameFormat, setFrameFormat] = useState<"jpg" | "png">("jpg");
  const videoFormats = supportedVideoFormats();
  const [videoExt, setVideoExt] = useState<"mp4" | "webm">(() => supportedVideoFormats()[0]?.ext ?? "webm");
  const videoFormat = videoFormats.find((f) => f.ext === videoExt) ?? videoFormats[0];

  const grab = (quality = 0.85): HTMLCanvasElement | null => {
    const v = videoRef.current; if (!v || !v.videoWidth) return null;
    const scale = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
    c.getContext("2d")?.drawImage(v, 0, 0, c.width, c.height);
    void quality; return c;
  };
  const sendFrame = async () => {
    if (sendingRef.current) return; // 上一帧还没传完就不叠，顺序不乱
    const c = grab(); if (!c) return;
    const dataUrl = c.toDataURL("image/jpeg", 0.85);
    setFrame(dataUrl);
    sendingRef.current = true;
    try {
      const d = new Date();
      const r = await api.saveLiveFrame({
        imageBase64: dataUrl.split(",")[1] ?? "", mimeType: "image/jpeg",
        title: `实时帧 ${d.getMonth() + 1}月${d.getDate()}日 ${clock(d.toISOString())}`,
        width: c.width, height: c.height,
      });
      setErr("");
      qc.setQueryData<LiveFrames>(["live-frames"], (old) => {
        const kept = (old?.frames ?? []).filter((f) => !r.deleted_ids.includes(f.id) && f.id !== r.frame.id);
        const all = [...kept, { ...r.frame, number: 0, from_newest: 0 }];
        return {
          frames: all.map((f, i) => ({ ...f, number: i + 1, from_newest: all.length - i })),
          count: r.count, limit: old?.limit ?? 100, retention_days: old?.retention_days ?? 7,
        };
      });
    } catch { setErr("这一帧没传上云机，正在下一帧再试。"); }
    finally { sendingRef.current = false; }
  };
  const placeInPhoto = async () => {
    if (!preview) return;
    setPlacing(true); setErr("");
    try {
      const r = await api.openLiveFrameInPhoto({ id: preview.id });
      void qc.invalidateQueries({ queryKey: ["photo"] }); void qc.invalidateQueries({ queryKey: ["drawings"] });
      onGoPhoto();
      onPhotoLinkResult(r.link);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "这一帧没放进照片区，请再试一次。");
      void framesQuery.refetch();
    } finally { setPlacing(false); }
  };
  // 随手删帧：选中的一帧、或者全部帧（收藏的留着）点删除，都是进
  // 临时文件夹这个垃圾桶、标上已删除，不再占最近 100 张，期限内能
  // 从素材管理找回。删完就地更新列表和编号。
  const dropFrames = (ids: number[]) => {
    qc.setQueryData<LiveFrames>(["live-frames"], (old) => {
      if (!old) return old;
      const kept = old.frames.filter((f) => !ids.includes(f.id));
      return {
        ...old,
        frames: kept.map((f, i) => ({ ...f, number: i + 1, from_newest: kept.length - i })),
        count: kept.length,
      };
    });
    void qc.invalidateQueries({ queryKey: ["drawings"] });
  };
  const deleteFrame = async (id: number, at: string) => {
    setErr("");
    try {
      const r = await api.deleteDrawing({ id });
      if (selectedId === id) setSelectedId(null);
      dropFrames([id]);
      setMsg(`${clock(at)} 这一帧删进临时文件夹（垃圾桶）了，还能从素材管理找回；${trashDaysText(r.retention_days)}。`);
    } catch { setErr("这一帧没删掉，请再试一次。"); void framesQuery.refetch(); }
  };
  const deleteAllFrames = async () => {
    setErr("");
    try {
      const r = await api.deleteMany({ ids: frames.map((f) => f.id) });
      setSelectedId(null);
      dropFrames(r.deleted);
      const kept = frames.length - r.deleted.length;
      setMsg(`${r.deleted.length} 帧删进临时文件夹（垃圾桶）了${kept ? `，收藏的 ${kept} 帧留着` : ""}，还能从素材管理找回；${trashDaysText(r.retention_days)}。${capturing ? "还在捕捉，新的帧会继续进来。" : ""}`);
    } catch { setErr("帧没删掉，请再试一次。"); void framesQuery.refetch(); }
  };
  const stop = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    if (recorderRef.current?.state !== "inactive") recorderRef.current?.stop();
    streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null;
    setCapturing(false); setWaiting(false); onCapturing(false);
  };
  useEffect(() => () => { stop(); }, // eslint-disable-next-line react-hooks/exhaustive-deps
  []);
  const start = async () => {
    setErr(""); setMsg("2 秒后开始捕捉，避免把你说话的内容录进去…"); setWaiting(true);
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
      setWaiting(false); setCapturing(true); onCapturing(true);
      setMsg("正在捕捉：每 1.5 秒存一帧到临时文件夹，最多最近 100 张，Sunny 都能看。你可以直接问 Sunny 看到的是什么。");
      void sendFrame();
      timerRef.current = setInterval(() => void sendFrame(), 1500);
    } catch {
      setWaiting(false);
      setErr("摄像头没打开：请允许摄像头权限再点开始捕捉；如果这个浏览器不支持摄像头，可以在照片区上传照片。");
    }
  };
  const freeze = async () => {
    const c = grab(); if (!c) { setErr("还没有画面，先点开始捕捉。"); return; }
    try {
      const enc = c.toDataURL("image/jpeg", 0.92);
      const saved = await api.uploadPhoto({
        title: `实时定格 ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`,
        document: JSON.stringify({ kind: "photo", width: c.width, height: c.height, originalFormat: "摄像头", storedFormat: "JPEG", editLog: ["实时视频定格"], sunnyStatus: "idle" }),
        imageBase64: enc.split(",")[1] ?? "", mimeType: "image/jpeg",
      });
      void qc.invalidateQueries({ queryKey: ["photo"] }); void qc.invalidateQueries({ queryKey: ["drawings"] });
      setMsg("定格保存好了，进了照片区和素材管理。");
      onPhotoLinkResult(saved.link);
    } catch { setErr("定格没存上，请再试一次。"); }
  };
  const toggleRecord = () => {
    if (recorderRef.current) { recorderRef.current.stop(); return; }
    const stream = streamRef.current; if (!stream) { setErr("先点开始捕捉，再录一小段。"); return; }
    // 按下面「视频」那组选的格式录（只列这台设备真能录的 MP4 / WebM）。
    const mime = videoFormat?.mime;
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      recorderRef.current = null; setRecording(false);
      const blob = new Blob(chunks, { type: rec.mimeType || "video/webm" });
      const ext = blob.type.includes("mp4") ? "mp4" : "webm";
      setClip({ blob, url: URL.createObjectURL(blob), ext });
      void (async () => {
        try {
          const poster = grab();
          await api.saveLiveClip({
            title: `实时视频 ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`,
            videoBase64: await toBase64(blob), mimeType: blob.type,
            posterBase64: poster ? poster.toDataURL("image/jpeg", 0.85).split(",")[1] : undefined,
          });
          void qc.invalidateQueries({ queryKey: ["drawings"] });
          setMsg("这一小段存进视频区了，下面也能直接下载。");
        } catch { setErr("这一小段没存上云机，但下面还能直接下载到本地。"); }
      })();
    };
    recorderRef.current = rec; rec.start(250); setRecording(true);
    setTimeout(() => { if (recorderRef.current === rec) rec.stop(); }, 30000);
  };
  const downloadFrame = async () => {
    let c = grab();
    const stored = frame || preview?.imageUrl || "";
    if (!c && stored) {
      // 摄像头已经停了就拿下面选中的那一帧（没选就是最新一帧），照样转成选的 JPG / PNG，不拿错格式冒充。
      const img = new Image();
      await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error("frame")); img.src = stored; })
        .catch(() => undefined);
      if (img.naturalWidth) {
        c = document.createElement("canvas");
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext("2d")?.drawImage(img, 0, 0);
      }
    }
    if (!c) { setErr("还没有画面可以下载。"); return; }
    const dataUrl = c.toDataURL(frameFormat === "png" ? "image/png" : "image/jpeg", 0.92);
    downloadBlob(await (await fetch(dataUrl)).blob(), `${fileName.trim().replace(/[\\/:*?"<>|]/g, "") || "实时捕捉"}.${frameFormat}`);
    setMsg("图片帧已下载到本地");
  };

  return (
    <div className="h-full overflow-y-auto pb-safe">
      <div className="mx-auto max-w-3xl px-3 py-3">
        <p className="text-sm leading-6 text-[var(--dim)]">摄像头捕捉画面，你可以跟 Sunny 说话问“看到的是什么植物”。这不是连续实时流：每 1.5 秒截一帧，存进素材管理的临时文件夹（7 天后删除），最多保留最近 100 张、约 150 秒，第 101 张进来就删最旧一张。这些帧 Sunny 都能看到、能跟你讨论；看中哪一帧，选出来放到照片区继续编辑。点开始后延迟 2 秒才捕捉，避免录进你说话的内容。</p>
        {msg && <p role="status" className="mt-2 text-sm font-semibold">{msg}</p>}
        {err && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{err}</p>}
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" disabled={capturing || waiting} onClick={() => void start()}
            className="h-14 rounded-2xl bg-[var(--accent)] text-lg font-bold text-[var(--on-accent)] disabled:opacity-50">
            {waiting ? "2 秒后开始…" : capturing ? "正在捕捉" : "开始捕捉"}
          </button>
          <button type="button" disabled={!capturing} onClick={stop}
            className="h-14 rounded-2xl bg-[#1b2537] text-lg font-bold text-white disabled:opacity-40 dark:bg-[#eef2f8] dark:text-[#1b2537]">停止</button>
        </div>
        <video ref={videoRef} playsInline muted aria-label="摄像头预览"
          className={`mt-3 w-full rounded-xl bg-black ${capturing ? "" : "hidden"}`} />
        {!capturing && !frame && (
          <div className="mt-3 flex aspect-video w-full items-center justify-center rounded-xl bg-[var(--surface)] px-4 text-center text-sm text-[var(--dim)]">
            点「开始捕捉」打开摄像头，画面会出现在这里。
          </div>
        )}
        <div ref={previewRef} className="mt-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 flex-1 text-base font-bold">
              最近的帧{frames.length ? `（${frames.length} / 100 张）` : ""}
            </h3>
            {frames.length > 0 && (
              <DeleteButton label="删掉全部帧" confirmLabel="确认全删进垃圾桶（收藏留着）" onDelete={deleteAllFrames} />
            )}
          </div>
          <p className="mt-1 text-xs leading-5 text-[var(--dim)]">
            每 1.5 秒一帧，在临时文件夹里只留最近 100 张（约 150 秒），7 天后删除。点下面任意一帧看大图，再放到照片区编辑；也可以直接跟 Sunny 说“把倒数第 3 帧放到照片区”，或报帧上的时间，Sunny 就放过去。放到照片区的是独立的一张，之后原帧被新的顶掉也不影响它。不想留的选中那一帧点「删除这一帧」，或者点上面「删掉全部帧」（收藏的留着）：删除都是先进临时文件夹这个垃圾桶、标上已删除，7 天内能从素材管理找回，没提走才自动删除。
          </p>
          {framesQuery.isPending ? (
            <p className="mt-2 text-sm text-[var(--dim)]">正在读临时文件夹里的帧…</p>
          ) : framesQuery.isError ? (
            <div className="mt-2 flex items-center gap-2">
              <p role="alert" className="text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">帧没读出来。</p>
              <button type="button" className={btn} onClick={() => void framesQuery.refetch()}>再读一次</button>
            </div>
          ) : preview ? (
            <>
              <p className="mt-2 text-sm font-bold">
                {preview.id === latest?.id && selectedId == null ? "最新一帧" : `第 ${preview.number} 帧 · 倒数第 ${preview.from_newest} 帧`}
                {" · "}{clock(preview.captured_at)}
              </p>
              {preview.imageUrl && (
                <img src={capturing && selectedId == null && frame ? frame : preview.imageUrl}
                  alt={`实时帧 ${clock(preview.captured_at)}`} className="mt-1.5 w-full rounded-xl bg-white" />
              )}
              <button type="button" disabled={placing} onClick={() => void placeInPhoto()}
                className="mt-2 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">
                {placing ? "正在放到照片区…" : `把 ${clock(preview.captured_at)} 这一帧放到照片区编辑`}
              </button>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <DeleteButton key={preview.id} label={`删除这一帧${preview.favorite ? "（已收藏）" : ""}`}
                  onDelete={() => deleteFrame(preview.id, preview.captured_at)} />
                {selectedId != null && (
                  <button type="button" className={`${btn} h-10`} onClick={() => setSelectedId(null)}>
                    回到最新一帧
                  </button>
                )}
              </div>
              <div className="mt-2 grid grid-cols-4 gap-1.5 sm:grid-cols-5" aria-label="最近的实时帧">
                {[...frames].reverse().map((f) => (
                  <button key={f.id} type="button"
                    aria-label={`选第 ${f.number} 帧，${clock(f.captured_at)}`}
                    aria-pressed={preview.id === f.id}
                    onClick={() => {
                      setSelectedId(f.id);
                      previewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                    }}
                    className={`overflow-hidden rounded-lg text-left ${preview.id === f.id ? "ring-2 ring-[var(--accent)]" : ""}`}>
                    {f.imageUrl
                      ? <img src={f.imageUrl} alt="" loading="lazy" className="aspect-[4/3] w-full bg-black object-cover" />
                      : <span className="block aspect-[4/3] w-full bg-[var(--surface)]" />}
                    <span className="block bg-[var(--surface)] px-1 py-0.5 text-[10px] font-bold leading-4">
                      {clock(f.captured_at)}
                    </span>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="mt-2 text-sm leading-6 text-[var(--dim)]">还没有帧：点上面「开始捕捉」，每 1.5 秒这里就多一张，最多最近 100 张。</p>
          )}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-1.5">
          <button type="button" className={`${btn} h-12`} disabled={!capturing} onClick={() => void freeze()}>拍照定格保存</button>
          <button type="button" className={`${btn} h-12`} disabled={!capturing} onClick={toggleRecord}>{recording ? "停止录制" : `录一小段${videoFormat ? ` ${videoFormat.label}` : ""}（最长30秒）`}</button>
        </div>
        {clip && <video src={clip.url} controls playsInline aria-label="刚录的一小段" className="mt-3 w-full rounded-xl bg-black" />}
        <div className="mt-3 rounded-2xl bg-[var(--surface)] p-3">
          <h3 className="text-base font-bold">下载到本地</h3>
          <label className="mt-2 block text-xs font-bold text-[var(--dim)]" htmlFor="live-name">文件名</label>
          <input id="live-name" value={fileName} maxLength={80} onChange={(e) => setFileName(e.target.value)}
            className="mt-1 h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base" />
          {/* 视频和图片帧是两回事，格式分两组标清楚：视频只有 MP4/WebM，
              JPG/PNG 只在图片帧那组。 */}
          <h4 className="mt-3 text-sm font-bold">视频（录的一小段）</h4>
          {videoFormats.length > 0 ? (
            <>
              <p className="mt-1 text-xs leading-5 text-[var(--dim)]">
                视频格式，录之前选好，上面录制按钮就按这个录。
                {videoFormats.length === 1 ? `这台设备的浏览器只能录 ${videoFormats[0]?.label}，录不出来的格式没列。` : ""}
              </p>
              <div className="mt-1.5 flex gap-1.5" aria-label="视频格式">
                {videoFormats.map((f) => (
                  <button key={f.ext} type="button" aria-label={`视频格式 ${f.label}`} aria-pressed={videoFormat?.ext === f.ext}
                    className={chip(videoFormat?.ext === f.ext)} onClick={() => setVideoExt(f.ext)}>{f.label}</button>
                ))}
              </div>
            </>
          ) : (
            <p className="mt-1 text-xs leading-5 text-[var(--dim)]">这台设备的浏览器没报能录哪种视频格式，录制时会用浏览器自己的默认视频格式，录完按钮上会写清实际是哪种。</p>
          )}
          {clip ? (
            <>
              <button type="button" onClick={() => downloadBlob(clip.blob, `${fileName.trim().replace(/[\\/:*?"<>|]/g, "") || "实时捕捉"}.${clip.ext}`)}
                className="mt-2 h-12 w-full rounded-xl bg-[#1b2537] text-base font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]">下载这一小段视频到本地（{clip.ext.toUpperCase()}）</button>
              {videoFormat && clip.ext !== videoFormat.ext && (
                <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">已录好的这段是 {clip.ext.toUpperCase()}；想换成 {videoFormat.label} 就按新选的再录一段，不会把旧文件改个后缀冒充。</p>
              )}
            </>
          ) : (
            <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">还没录视频：开始捕捉后点上面「录一小段」，录完就能在这里下载。</p>
          )}
          <h4 className="mt-4 border-t border-[var(--border)] pt-3 text-sm font-bold">图片帧（当前画面的一张图）</h4>
          <p className="mt-1 text-xs leading-5 text-[var(--dim)]">这是截一张图，不是视频，所以才是图片格式。</p>
          <div className="mt-1.5 flex gap-1.5" aria-label="图片帧格式">
            {(["jpg", "png"] as const).map((f) => <button key={f} type="button" aria-label={`图片帧格式 ${f.toUpperCase()}`} aria-pressed={frameFormat === f} className={chip(frameFormat === f)} onClick={() => setFrameFormat(f)}>{f.toUpperCase()}</button>)}
          </div>
          <button type="button" onClick={() => void downloadFrame()}
            className="mt-2 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)]">下载图片帧到本地（{frameFormat.toUpperCase()}）</button>
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            <button type="button" className={`${btn} h-11`} onClick={onGoPhoto}>去照片区</button>
            <button type="button" className={`${btn} h-11`} onClick={onGoVideo}>去视频区处理</button>
          </div>
          <p className="mt-2 text-xs leading-5 text-[var(--dim)]">抓到的画面、视频放哪个区，也可以直接跟 Sunny 说，Sunny 按你的意思放置和处理。</p>
        </div>
      </div>
    </div>
  );
}
