import { useEffect, useRef, useState } from "react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { bytesToBase64 } from "@hatch/space-sdk/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { DeleteButton, trashDaysText } from "./DeleteButton";
import { VoicePacks } from "./VoicePacks";
const FIELDS = actionFields<typeof Actions>();
// Waveform from the open-source wavesurfer.js 7.9.5 (BSD-3-Clause,
// https://wavesurfer.xyz) — used as a library, credit kept in the UI.
import WaveSurfer from "wavesurfer.js";

// 音频区: file processing first, Muse (FFmpeg and friends on the cloud
// machine) for the heavy work — separation, pitch, consented voice
// synthesis, game sounds. Browser edits use the Web Audio API; the waveform
// is wavesurfer.js (BSD-3); AudioMass (MIT) / Tone.js (MIT) are design
// references only, no code or interface copied.
type Doc = {
  kind: "audio"; duration: number; originalName?: string; originalFormat?: string;
  storedFormat?: string; audioBlobKey?: string; editLog?: string[]; transcript?: string;
  sunnyRequest?: string; sunnyStatus?: string; sunnyError?: string; sourceNote?: string;
  generationScheme?: string; generationSchemeLabel?: string; generationPrompt?: string;
  generationKind?: "music" | "sfx"; generationRecordingId?: number;
  soundKind?: "original" | "processed" | "generated" | "free";
  derivedFromTitle?: string; processLabel?: string;
  voicePackId?: number; voicePackName?: string; spokenText?: string;
};
// 生成方案, all inside the little settings icon beside 找免费可商用 so
// the audio zone itself stays as simple as it was. Tickable several at
// once: the same description is made independently by each ticked scheme
// and the results sit together in 方案对比 to hear side by side. Every
// one is a synthesis method the cloud machine really runs — the wording
// says 合成/式 where it matters, never a real instrument or a model
// that is not there.
type MusicScheme = "melody" | "chiptune" | "piano" | "ambient" | "electronic" | "orchestral";
const MUSIC_SCHEMES: { id: MusicScheme; label: string; desc: string }[] = [
  { id: "melody", label: "旋律合成", desc: "主旋律加和弦、低音、轻鼓，普通关卡背景音乐" },
  { id: "chiptune", label: "8-bit 芯片音", desc: "方波和噪声鼓，老游戏机那种复古声" },
  { id: "piano", label: "钢琴式", desc: "钢琴式合成音色加分解和弦，抒情干净" },
  { id: "ambient", label: "环境氛围", desc: "长音垫底慢慢变，没有强节拍" },
  { id: "electronic", label: "电子节奏", desc: "合成贝斯、鼓机节拍、快速琶音，推进感强" },
  { id: "orchestral", label: "管弦式编排", desc: "弦乐式长音加铜管式主旋律，气势大" },
];
type SfxScheme = "realistic" | "retro" | "cartoon" | "ui" | "cinematic";
const SFX_SCHEMES: { id: SfxScheme; label: string; desc: string }[] = [
  { id: "realistic", label: "写实合成", desc: "模拟金属、木头、水、风这些真实材质的声音" },
  { id: "retro", label: "8-bit 复古", desc: "方波短促电子声，老游戏机的跳跃声、金币声" },
  { id: "cartoon", label: "卡通夸张", desc: "音高大滑动、弹跳滑稽的动画式音效" },
  { id: "ui", label: "界面提示音", desc: "干净短音，适合按钮、确认、奖励提示" },
  { id: "cinematic", label: "电影感", desc: "低频重击加大混响，爆炸、首领出场那种" },
];
type GenSettings = { music: MusicScheme[]; sfx: SfxScheme[]; with_recording: boolean };
const btn = "rounded-lg bg-[var(--bg)] px-2.5 py-1.5 text-sm font-bold text-[var(--text)] disabled:opacity-40";
const chip = (on: boolean) => `rounded-lg px-2.5 py-1.5 text-sm font-bold ${on ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`;
const fmtTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const fmtWhen = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
/** What a row of the 声音列表 is: the original data, one processing of
 *  some file, or a newly generated / found sound. Rows made before
 *  soundKind existed are told apart by what they already carry. */
function soundBadge(a: { title: string; origin: string; source_id: number | null }, d: Doc | null): string {
  const original = d?.originalName?.startsWith("录音") || a.title.startsWith("录音") ? "原始录音" : "上传原文件";
  const made = d?.generationKind === "sfx" ? "新生成的音效" : d?.generationKind === "music" ? "新生成的音乐" : "新生成的声音";
  if (d?.soundKind === "original") return original;
  if (d?.soundKind === "processed") return "处理后的";
  if (d?.voicePackName) return `音色包《${d.voicePackName}》念的`;
  if (d?.soundKind === "generated") return made;
  if (d?.soundKind === "free") return "找来的免费可商用";
  if (d?.generationScheme) return made;
  if (a.source_id != null) return "处理后的";
  if (a.origin === "sunny") return d?.sunnyRequest?.startsWith("免费可商用") ? "找来的免费可商用" : made;
  return original;
}

function wavBlob(buf: AudioBuffer): Blob {
  const ch = Math.min(2, buf.numberOfChannels), n = buf.length, sr = buf.sampleRate;
  const bytes = new Uint8Array(44 + n * ch * 2), v = new DataView(bytes.buffer);
  const txt = (at: number, t: string) => [...t].forEach((c, i) => bytes.set([c.charCodeAt(0)], at + i));
  txt(0, "RIFF"); v.setUint32(4, 36 + n * ch * 2, true); txt(8, "WAVEfmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
  txt(36, "data"); v.setUint32(40, n * ch * 2, true);
  const chans = Array.from({ length: ch }, (_, i) => buf.getChannelData(i));
  let o = 44;
  for (let i = 0; i < n; i++) for (const c of chans) {
    v.setInt16(o, Math.max(-1, Math.min(1, c[i] ?? 0)) * 32767, true); o += 2;
  }
  return new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" });
}
async function toBase64(blob: Blob): Promise<string> { return bytesToBase64(new Uint8Array(await blob.arrayBuffer())); }
async function decodeBytes(data: ArrayBuffer): Promise<AudioBuffer> {
  const ctx = new AudioContext();
  try { return await ctx.decodeAudioData(data); } finally { void ctx.close(); }
}
async function render(buf: AudioBuffer, seconds: number, setup: (ctx: OfflineAudioContext, src: AudioBufferSourceNode) => void, rate = 1) {
  const ctx = new OfflineAudioContext(Math.min(2, buf.numberOfChannels), Math.ceil(seconds * buf.sampleRate), buf.sampleRate);
  const src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = rate;
  setup(ctx, src); src.start();
  return ctx.startRendering();
}
function sliceBuffer(buf: AudioBuffer, from: number, to: number, remove = false): Promise<AudioBuffer> {
  const sr = buf.sampleRate;
  const parts = remove ? [[0, from], [to, buf.duration]] : [[from, to]];
  const len = Math.max(1, Math.round(parts.reduce((a, [x, y]) => a + Math.max(0, (y ?? 0) - (x ?? 0)), 0) * sr));
  const ctx = new OfflineAudioContext(Math.min(2, buf.numberOfChannels), len, sr);
  let at = 0;
  for (const [x, y] of parts) {
    if ((y ?? 0) <= (x ?? 0)) continue;
    const s = ctx.createBufferSource(); s.buffer = buf; s.connect(ctx.destination);
    s.start(at, x, (y ?? 0) - (x ?? 0)); at += (y ?? 0) - (x ?? 0);
  }
  return ctx.startRendering();
}

/** 说明收在标题旁边的小问号里：默认不占地方，点一下才显示，再点收起。 */
function SectionTitle({ title, info }: { title: string; info?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="flex items-center gap-1.5">
        <h3 className="text-sm font-bold">{title}</h3>
        {info && (
          <button type="button" aria-label={`${title}的说明`} aria-expanded={open}
            onClick={() => setOpen(!open)}
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-xs font-bold ${open ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--border)] text-[var(--dim)]"}`}>?</button>
        )}
      </div>
      {open && info && <p className="mt-1 text-xs leading-5 text-[var(--dim)]">{info}</p>}
    </>
  );
}

/** wavesurfer.js waveform: tap anywhere to jump there, play from here. */
function Waveform({ url }: { url: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0); const [total, setTotal] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!hostRef.current) return;
    const ws = WaveSurfer.create({
      container: hostRef.current, url, height: 58, barWidth: 3, barGap: 1.5,
      barRadius: 2, waveColor: "#8fa3ba", progressColor: "#e4572e", cursorColor: "#e4572e",
      cursorWidth: 2, normalize: true, dragToSeek: true,
    });
    wsRef.current = ws;
    ws.on("ready", (d) => setTotal(d));
    ws.on("timeupdate", (t) => setAt(t));
    ws.on("play", () => setPlaying(true));
    ws.on("pause", () => setPlaying(false));
    ws.on("finish", () => setPlaying(false));
    ws.on("error", () => setFailed(true));
    return () => { ws.destroy(); wsRef.current = null; };
  }, [url]);
  if (failed) return <audio controls src={url} aria-label="播放当前音频" className="mt-2 w-full" />;
  return (
    <div className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
      <div ref={hostRef} aria-label="音频波形，点一下跳到那里" />
      <div className="mt-1.5 flex items-center gap-2">
        <button type="button" aria-label={playing ? "暂停" : "播放当前音频"}
          className="h-11 rounded-xl bg-[var(--accent)] px-5 text-base font-bold text-[var(--on-accent)]"
          onClick={() => void wsRef.current?.playPause()}>
          {playing ? "暂停" : "播放"}
        </button>
        <span className="text-sm font-bold text-[var(--dim)]">{fmtTime(at)} / {fmtTime(total)}</span>
        <span className="min-w-0 flex-1 text-right text-[10px] text-[var(--dim)]">点波形跳到那里 · wavesurfer.js（BSD-3）</span>
      </div>
    </div>
  );
}

export function AudioBoard() {
  const qc = useQueryClient();
  const state = useQuery({ queryKey: ["audio"], queryFn: () => api.getAudioState({}), staleTime: 0, refetchOnWindowFocus: true, refetchIntervalInBackground: true, refetchInterval: 3000 });
  const current = state.data?.current ?? null;
  const [doc, setDoc] = useState<Doc | null>(null);
  const [msg, setMsg] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState("");
  const [request, setRequest] = useState("");
  const [sel, setSel] = useState({ from: 0, to: 0 });
  const [volume, setVolume] = useState(100); const [speed, setSpeed] = useState(100);
  const [fade, setFade] = useState(1); const [eq, setEq] = useState({ low: 0, mid: 0, high: 0 });
  const [format, setFormat] = useState("wav"); const [fileName, setFileName] = useState("");
  const [recording, setRecording] = useState(false);
  const [gamePrompt, setGamePrompt] = useState("");
  const [gameKind, setGameKind] = useState<"sfx" | "music" | "free">("sfx");
  const [genSettings, setGenSettings] = useState<GenSettings | null>(null);
  const [genOpen, setGenOpen] = useState(false);
  const knownRef = useRef(""); const bufferRef = useRef<AudioBuffer | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const previewRef = useRef<HTMLAudioElement | null>(null);
  const [previewId, setPreviewId] = useState<number | null>(null);
  const [picking, setPicking] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => () => { previewRef.current?.pause(); }, []);

  useEffect(() => {
    if (!current) return;
    const key = `${current.id}:${current.updated_at}`;
    if (knownRef.current === key) return;
    knownRef.current = key; bufferRef.current = null;
    try {
      const d = JSON.parse(current.document) as Doc; setDoc(d); setRequest(d.sunnyRequest ?? "");
      setSel({ from: 0, to: d.duration || 0 });
    } catch { setDoc({ kind: "audio", duration: 0 }); }
    setFileName(current.title.replace(/[\\/:*?"<>|]/g, "") || "我的音频");
    if (current.url) void fetch(current.url).then((r) => r.arrayBuffer()).then(decodeBytes).then((b) => {
      bufferRef.current = b;
      setSel((s) => ({ from: 0, to: s.to || b.duration }));
    }).catch(() => undefined);
  }, [current]);

  // The settings sheet's choices, remembered on the server; taken from
  // the first response so the 3s poll never fights a tick in flight.
  useEffect(() => {
    if (!genSettings && state.data) setGenSettings(state.data.generation_settings);
  }, [genSettings, state.data]);
  const gen: GenSettings = genSettings ?? { music: ["melody"], sfx: ["realistic"], with_recording: true };
  const saveGen = (next: GenSettings) => {
    setGenSettings(next);
    void api.setAudioGenerationSettings(next).catch(() => setErr("设置没存上，请再点一次。"));
  };
  const refresh = async () => { knownRef.current = ""; await qc.invalidateQueries({ queryKey: ["audio"] }); void qc.invalidateQueries({ queryKey: ["drawings"] }); };
  const upload = async (file: File | Blob, name: string) => {
    setBusy("正在读音频…"); setErr("");
    try {
      if (file.size > 60 * 1024 ** 2) throw new Error("这个文件超过 60 MB，先剪短一点再上传。");
      let duration = 0;
      try { duration = (await decodeBytes(await file.arrayBuffer())).duration; }
      catch { throw new Error("这个音频浏览器解不出来。支持 MP3、WAV、M4A、AAC、OGG、FLAC、WebM；别的格式请先转成 MP3 或 WAV。"); }
      const ext = (name.split(".").pop() ?? "音频").toUpperCase();
      const d: Doc = { kind: "audio", duration, originalName: name, originalFormat: ext, storedFormat: ext, editLog: [], sunnyStatus: "idle" };
      await api.uploadAudio({ title: (name.replace(/\.[^.]+$/, "") || "我的音频").slice(0, 80), document: JSON.stringify(d), audioBase64: await toBase64(file), mimeType: file.type || "audio/mpeg" });
      await refresh(); setMsg(`${name.startsWith("录音") ? "录音存好了" : "音频上传好了"}，作为原始文件进了上面声音列表并选中了它：之后怎么处理、生成什么，都另存新的一条，这份原始数据绝不覆盖。先放在临时文件夹（7 天后删除；想永久留，就在素材管理里移到项目文件夹或收藏）。直接跟 Muse 说想怎么处理，或者自己剪。`);
    } catch (e) { setErr(e instanceof Error ? e.message : "音频没传上来，请再试一次。"); }
    finally { setBusy(""); }
  };
  const commit = async (buf: AudioBuffer, label: string) => {
    if (!current || !doc) return;
    setBusy(`正在${label}，另存成新文件…`); setErr("");
    try {
      const d: Doc = { ...doc, duration: buf.duration, storedFormat: "WAV", editLog: [...(doc.editLog ?? []).slice(-39), label], sunnyStatus: "idle" };
      // Never over the picked file, and never picked for the user:
      // the server adds this as its own row and leaves the pick where
      // the user put it — selecting the new one is the user's call.
      const r = await api.autosaveAudio({ id: current.id, label, document: JSON.stringify(d), audioBase64: await toBase64(wavBlob(buf)), mimeType: "audio/wav" });
      knownRef.current = ""; await refresh();
      listRef.current?.scrollTo({ top: 0 });
      setMsg(`${label}好了，列表里多了一项《${r.title}》，还没有选中——选中的还是《${current.title}》。想听或接着改新的，就点它前面的圆圈选中它。`);
    } catch { setErr(`${label}没存上，原音频还在，请再试一次。`); }
    finally { setBusy(""); }
  };
  const withBuffer = async (fn: (b: AudioBuffer) => Promise<AudioBuffer>, label: string) => {
    const b = bufferRef.current;
    if (!b) { setErr("音频还在读，等一下再点；读不出来就让 Muse 在云机处理。"); return; }
    try { await commit(await fn(b), label); } catch { setErr(`${label}没做成，原音频还在。`); }
  };
  const secondFile = async (file: File, how: "append" | "mix") => {
    const b = bufferRef.current; if (!b) return;
    try {
      const other = await decodeBytes(await file.arrayBuffer());
      const seconds = how === "append" ? b.duration + other.duration : Math.max(b.duration, other.duration);
      const ctx = new OfflineAudioContext(2, Math.ceil(seconds * b.sampleRate), b.sampleRate);
      const a = ctx.createBufferSource(); a.buffer = b; a.connect(ctx.destination); a.start();
      const s = ctx.createBufferSource(); s.buffer = other;
      if (how === "mix") { const g = ctx.createGain(); g.gain.value = 0.45; s.connect(g); g.connect(ctx.destination); s.start(); }
      else { s.connect(ctx.destination); s.start(b.duration); }
      await commit(await ctx.startRendering(), how === "append" ? "拼接" : "混音加背景音");
    } catch { setErr("第二段音频读不出来，换一个 MP3/WAV 试试。"); }
  };
  const askSunny = async (prompt: string) => {
    if (!current || !prompt.trim()) { setErr("先写一句想让 Muse 怎么处理，或者直接在聊天里说话。"); return; }
    setBusy("正在发给 Muse…"); setErr("");
    try {
      const r = await api.requestAudioEdit({ id: current.id, prompt: prompt.trim() });
      if (doc) setDoc({ ...doc, sunnyRequest: prompt.trim(), sunnyStatus: r.status });
      await refresh();
      setMsg(!r.ok ? "处理任务没发出去，请再试一次"
        : /转成文字|转文字|转写/.test(prompt)
          ? `Muse 正在把选中的《${current.title}》转成文字；处理模块下面已经出了文字区域，转好了全文就显示在那里，不进声音列表，原文件原样留着。`
          : `Muse 正在云机处理选中的《${current.title}》，处理好了列表里多一项、不会自动选中，原文件原样留着；好了点新项前面的圆圈就能选中它。`);
    } catch { setErr("处理任务没发出去，请再试一次。"); } finally { setBusy(""); }
  };
  const download = async (how: "download" | "share") => {
    if (!current?.url) return;
    if (format !== "wav" && format !== "original") {
      await askSunny(`把这段音频转换成 ${format.toUpperCase()} 格式写回音频区，我要下载`);
      setMsg(`浏览器编码不了 ${format.toUpperCase()}，已让 Muse 在云机用 FFmpeg 转码，转码版是列表里新的一项、不会自动选中，原文件不动；好了点它前面的圆圈选中，再点下载到本地。`);
      return;
    }
    setBusy("正在做文件…");
    try {
      const blob = format === "wav" && bufferRef.current ? wavBlob(bufferRef.current) : await (await fetch(current.url)).blob();
      const ext = format === "wav" ? "wav" : (doc?.storedFormat ?? "mp3").toLowerCase();
      const name = `${fileName.trim().replace(/[\\/:*?"<>|]/g, "") || "我的音频"}.${ext}`;
      if (how === "share") {
        const f = new File([blob], name, { type: blob.type || "audio/wav" });
        if (navigator.canShare?.({ files: [f] })) { await navigator.share({ files: [f], title: name }); setMsg(`${name} 已经分享出去了`); return; }
      }
      const url = URL.createObjectURL(blob); const a = document.createElement("a");
      a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 4000);
      setMsg(`已下载 ${name} 到本地`);
    } catch { setErr("文件没做出来，请再试一次。"); } finally { setBusy(""); }
  };
  const toggleRecord = async () => {
    if (recorderRef.current) { recorderRef.current.stop(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream); const chunks: Blob[] = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop()); recorderRef.current = null; setRecording(false);
        const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
        void upload(blob, `录音.${(rec.mimeType || "").includes("mp4") ? "m4a" : "webm"}`);
      };
      recorderRef.current = rec; rec.start(); setRecording(true);
    } catch { setErr("麦克风没打开：请允许麦克风权限，或者直接上传音频文件。"); }
  };
  const askGameAudio = async () => {
    if (!gamePrompt.trim()) { setErr("先描述想要什么声音，比如「金币叮的一声」或「森林关卡的轻快循环音乐」。"); return; }
    const picked = gameKind === "music" ? gen.music : gameKind === "sfx" ? gen.sfx : [];
    setBusy(gameKind === "free" ? "Muse 正在网上找免费可商用的，核对许可中…" : "Muse 正在生成…"); setErr("");
    try {
      const r = await api.requestGameAudio({
        prompt: gamePrompt.trim(), kind: gameKind, withRecording: gen.with_recording,
        ...(current?.url ? { selectedId: current.id } : {}),
        ...(gameKind !== "free" ? { schemes: picked } : {}),
      });
      await refresh();
      // The description stays in the box on purpose: dissatisfied with
      // the effect, tick other schemes and generate the same music again
      // without retyping it. Earlier ones are never overwritten.
      const goingWith = gen.with_recording && current?.url ? `，配合列表里选中的《${current.title}》` : "";
      setMsg(!r.ok ? "任务没发出去，请再试一次"
        : gameKind !== "free"
          ? `已按设置里的 ${picked.length} 个方案开始生成（${(gameKind === "music" ? MUSIC_SCHEMES : SFX_SCHEMES).filter((x) => (picked as string[]).includes(x.id)).map((x) => x.label).join("、")}）${goingWith}，每个方案是声音列表里新的一条、互不覆盖，原始文件也原样留着，选中还是原来那个；好了在下面「方案对比」里逐段试听，合要求的在列表里选中它。描述还留着，不满意就点设置图标换方案再生成。`
          : `Muse 正在找${goingWith ? `（配合选中的《${current?.title}》挑）` : ""}，好了是声音列表里新的一条，能马上试听和下载`);
    } catch { setErr("任务没发出去，请再试一次。"); } finally { setBusy(""); }
  };
  const toggleScheme = <T extends string>(kind: "music" | "sfx", all: { id: T }[], id: T) => {
    const cur = gen[kind] as T[];
    if (cur.includes(id) && cur.length === 1) { setErr("至少留一个生成方案。"); return; }
    setErr("");
    saveGen({ ...gen, [kind]: cur.includes(id)
      ? cur.filter((x) => x !== id)
      : all.map((x) => x.id).filter((x) => x === id || cur.includes(x)) });
  };
  const schemeRows = <T extends string>(kind: "music" | "sfx", all: { id: T; label: string; desc: string }[]) => (
    <div className="mt-1.5 grid gap-1.5 min-[480px]:grid-cols-2" aria-label={kind === "music" ? "音乐生成方案" : "音效生成方案"}>
      {all.map((x) => (
        <label key={x.id}
          className={`flex cursor-pointer items-start gap-2 rounded-xl border px-3 py-2.5 ${(gen[kind] as T[]).includes(x.id) ? "border-[var(--accent)] bg-[var(--bg)]" : "border-[var(--border)]"}`}>
          <input type="checkbox" aria-label={`${kind === "music" ? "音乐" : "音效"}生成方案：${x.label}`}
            checked={(gen[kind] as T[]).includes(x.id)}
            onChange={() => toggleScheme(kind, all, x.id)} className="mt-0.5 h-5 w-5 shrink-0" />
          <span className="min-w-0">
            <span className="block text-sm font-bold">{x.label}</span>
            <span className="block text-xs leading-5 text-[var(--dim)]">{x.desc}</span>
          </span>
        </label>
      ))}
    </div>
  );
  // 方案对比: every scheme generation grouped by kind and the exact
  // description it was made from, newest description first, so one
  // description's schemes — generated together or added later after
  // hearing the first — are heard side by side.
  const schemeGroups = (() => {
    const rows = (state.data?.audios ?? []).flatMap((a) => {
      try {
        const d = JSON.parse(a.document) as Doc;
        return d.generationScheme ? [{ audio: a, doc: d }] : [];
      } catch { return []; }
    });
    const byPrompt = new Map<string, typeof rows>();
    for (const r of rows) {
      const key = `${r.doc.generationKind ?? "music"}\n${r.doc.generationPrompt ?? r.doc.sunnyRequest ?? ""}`;
      byPrompt.set(key, [...(byPrompt.get(key) ?? []), r]);
    }
    return [...byPrompt.entries()]
      .map(([key, items]) => ({
        key, kind: items[0]?.doc.generationKind ?? "music",
        prompt: items[0]?.doc.generationPrompt ?? items[0]?.doc.sunnyRequest ?? "",
        items: [...items].sort((a, b) => a.audio.created_at.localeCompare(b.audio.created_at)),
        latest: items.reduce((m, r) => (r.audio.created_at > m ? r.audio.created_at : m), ""),
      }))
      .sort((a, b) => b.latest.localeCompare(a.latest));
  })();
  // 声音列表: one row per file, newest made first. The original
  // recording/upload, every processing and every newly generated sound
  // are all here and none overwrites another; exactly one is picked
  // (多选一, a radio — never several) and everything below the list
  // works on that file.
  const soundRows = (state.data?.audios ?? []).map((a) => {
    let d: Doc | null = null;
    try { d = JSON.parse(a.document) as Doc; } catch { /* row still listed */ }
    return { audio: a, doc: d };
  });
  const titleOf = (id?: number) => soundRows.find((r) => r.audio.id === id)?.audio.title;
  const pickedId = picking ?? current?.id ?? null;
  const pick = async (id: number) => {
    if (id === current?.id) return;
    setPicking(id); setErr("");
    try { await api.openAudio({ id }); knownRef.current = ""; await refresh(); }
    catch { setErr("这个文件没选上，请再点一次。"); }
    finally { setPicking(null); }
  };
  const togglePreview = (id: number, url: string) => {
    if (previewId === id) { previewRef.current?.pause(); setPreviewId(null); return; }
    previewRef.current?.pause();
    const el = new Audio(url);
    previewRef.current = el;
    el.onended = () => setPreviewId((cur) => (cur === id ? null : cur));
    void el.play().then(() => setPreviewId(id)).catch(() => setErr("这段没播出来，选中它看下面的波形试试。"));
  };
  // 随手删列表里的一条：整段进临时文件夹这个垃圾桶，期限内能找回，
  // 其他条（原始的、处理过的、生成的）一点不动。
  const deleteAudio = async (a: { id: number; title: string }) => {
    setErr("");
    try {
      const r = await api.deleteDrawing({ id: a.id });
      if (previewId === a.id) { previewRef.current?.pause(); setPreviewId(null); }
      knownRef.current = ""; bufferRef.current = null;
      await refresh();
      setMsg(`《${a.title}》删进临时文件夹（垃圾桶）了，列表里其他文件都没动；还能去素材管理临时文件夹点开找回，${trashDaysText(r.retention_days)}。`);
    } catch { setErr("这段没删掉，请再试一次。"); }
  };
  const duration = doc?.duration ?? 0;
  // 转文字的文字区域: right under the 跟 Muse 说怎么处理 module,
  // never in the 声音列表 — a long article in the list would wreck
  // it. The area appears as soon as 转文字 is tapped (pending) and
  // stays while the picked file has a transcript; long text scrolls
  // inside its own box so the functions below keep their place.
  const transcribing = doc?.sunnyStatus === "pending" && /转成文字|转文字|转写/.test(doc?.sunnyRequest ?? "");

  return (
    <div className="h-full overflow-y-auto pb-safe">
      <div className="mx-auto max-w-3xl px-2.5 py-2">
        <section aria-label="声音列表" className="rounded-2xl bg-[var(--surface)] p-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 flex-1 text-base font-bold">声音列表
              <span className="ml-2 text-xs font-semibold text-[var(--dim)]">{soundRows.length} 个文件 · 多选一</span></h3>
            <button type="button" className={`${btn} h-10`} onClick={() => void toggleRecord()}>{recording ? "停止录音" : "录音"}</button>
            <label className="flex h-10 cursor-pointer items-center rounded-xl bg-[var(--accent)] px-3.5 text-sm font-bold text-[var(--on-accent)]">
              上传音频
              <input type="file" aria-label="上传音频" className="sr-only" accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac,.webm"
                onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f, f.name); }} />
            </label>
          </div>
          <p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">框里上下拖看更多；点左边的圆圈选中一项（中间出小点），下面功能都对它操作。修改出来的只多一项、不自动选中。</p>
          {state.isPending && <p className="flex h-[176px] items-center justify-center text-center text-sm text-[var(--dim)]">正在拿声音列表…</p>}
          {!state.isPending && soundRows.length === 0 && (
            <p className="flex h-[176px] items-center justify-center px-3 text-center text-sm text-[var(--dim)]"><span className="font-bold text-[var(--text)]">列表里还没有声音。</span>点上面「上传音频」选一个文件，或者录一段；也可以在下面直接让 Muse 生成音效或音乐。</p>
          )}
          {soundRows.length > 0 && (
            <div ref={listRef} role="radiogroup" aria-label="声音列表，多选一，只能选一个文件，框里上下拖看更多"
              className="mt-1.5 h-[176px] space-y-1 overflow-y-auto overscroll-contain rounded-xl border border-[var(--border)] p-1.5 [-webkit-overflow-scrolling:touch]">
              {soundRows.map(({ audio: a, doc: d }) => {
                const picked = a.id === pickedId;
                const from = d?.derivedFromTitle ?? (a.source_id != null ? titleOf(a.source_id) : undefined);
                const withTitle = titleOf(d?.generationRecordingId);
                return (
                  <div key={a.id} className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 ${picked ? "border-[var(--accent)] bg-[var(--bg)]" : "border-[var(--border)]"}`}>
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                      <input type="radio" name="sound-list" aria-label={`选中这个文件：${a.title}`}
                        checked={picked} onChange={() => void pick(a.id)}
                        className={`h-6 w-6 shrink-0 cursor-pointer appearance-none rounded-full border-2 bg-[var(--surface)] ${picked ? "border-[var(--accent)]" : "border-[var(--dim)]"}`}
                        style={picked ? { background: "radial-gradient(circle, var(--accent) 0 5px, var(--surface) 6px)" } : undefined} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-bold">{a.favorite ? "★ " : ""}{a.title}
                          {picked && <span className="ml-2 text-xs font-bold text-[var(--accent)]">选中的</span>}</span>
                        <span className="block truncate text-xs leading-5 text-[var(--dim)]">
                          {soundBadge(a, d)}
                          {d?.sunnyStatus === "pending" ? (a.url ? " · Muse 正在处理它…" : " · Muse 正在做…") : d?.sunnyStatus === "failed" && !a.url ? " · 没做出来" : ` · ${fmtTime(d?.duration || 0)}${d?.storedFormat ? ` · ${d.storedFormat}` : ""}`}
                          {` · ${fmtWhen(a.created_at)}`}
                          {from ? ` · 由《${from}》处理${d?.processLabel ? ` · ${d.processLabel}` : ""}` : ""}
                          {withTitle ? ` · 配合《${withTitle}》做的` : ""}
                        </span>
                      </span>
                    </label>
                    {a.url && (
                      <button type="button" className="shrink-0 rounded-lg bg-[var(--bg)] px-2.5 py-1.5 text-sm font-bold text-[var(--text)]"
                        aria-label={`${previewId === a.id ? "停止试听" : "试听"}：${a.title}`}
                        onClick={() => togglePreview(a.id, a.url ?? "")}>{previewId === a.id ? "停止" : "试听"}</button>
                    )}
                    <DeleteButton label="删除" ariaLabel={`删除声音列表里的《${a.title}》`} onDelete={() => deleteAudio(a)} />
                  </div>
                );
              })}
            </div>
          )}
        </section>
        {busy && <p role="status" className="mt-2 text-sm font-bold">{busy}</p>}
        {msg && <p role="status" className="mt-2 text-sm font-semibold">{msg}</p>}
        {err && <p role="alert" className="mt-2 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{err}</p>}
        {current && doc && (
          <>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-sm font-bold">选中的文件：{current.favorite ? "★ " : ""}{current.title}
                <span className="ml-2 font-semibold text-[var(--dim)]">{fmtTime(duration)} · {doc.storedFormat ?? ""}{` · ${soundBadge(current, doc)}`}</span></p>
            </div>
            {current.note && <p className="mt-0.5 text-sm text-[var(--dim)]">{current.note}</p>}
            {doc.sourceNote && <p className="mt-0.5 break-all text-xs leading-5 text-[var(--dim)]">来源与许可：{doc.sourceNote}</p>}
            {doc.sunnyStatus === "pending" && <p role="status" className="mt-2 rounded-xl bg-[var(--surface)] px-3 py-2.5 text-sm font-bold">Muse 正在处理音频：{doc.sunnyRequest}…好了能马上播放。</p>}
            {doc.sunnyStatus === "failed" && doc.sunnyError && <p role="alert" className="mt-2 rounded-xl bg-[var(--surface)] px-3 py-2.5 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">{doc.sunnyError}</p>}
            {current.url && <Waveform key={`${current.id}-${current.updated_at}`} url={current.url} />}
          </>)}
        <div className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
          <SectionTitle title="游戏音效 / 音乐" info="描述想要的声音，Muse 马上生成；或让 Muse 在网上找明确免费可商用的，核对过许可才拿来，来源和许可会写在音频下面。新生成的每段都另存一项进上面声音列表、不会自动选中，原始文件和以前的都原样留着；设置里「配合选中的声音」勾着时，就按列表里选中的那个文件来配。生成方式在「找免费可商用」右边的小设置图标里选。也可以直接在聊天里跟 Muse 描述。" />
          {gen.with_recording && current?.url && <p className="mt-1 text-xs font-bold">配合列表里选中的《{current.title}》生成（它本身不动）</p>}
          <textarea aria-label="描述需要的游戏音效或音乐" value={gamePrompt} rows={2} {...FIELDS.requestGameAudio.prompt}
            placeholder="比如：捡到金币叮的一声，短一点；或森林关卡轻快的循环音乐"
            onChange={(e) => setGamePrompt(e.target.value)}
            className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base" />
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5" aria-label="音效来源">
            {([["sfx", "生成音效"], ["music", "生成音乐"], ["free", "找免费可商用"]] as ["sfx" | "music" | "free", string][]).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={gameKind === k} className={chip(gameKind === k)} onClick={() => setGameKind(k)}>{l}</button>
            ))}
            <button type="button" aria-label="生成设置" title="生成设置" onClick={() => setGenOpen(true)}
              className="flex h-10 w-10 items-center justify-center rounded-lg bg-[var(--bg)] text-[var(--dim)]">
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="3" />
                <circle cx="12" cy="12" r="6.2" />
                <path strokeWidth="2.6" d="M12 2.6v3.2M12 18.2v3.2M2.6 12h3.2M18.2 12h3.2M5.4 5.4l2.3 2.3M16.3 16.3l2.3 2.3M18.6 5.4l-2.3 2.3M7.7 16.3l-2.3 2.3" />
              </svg>
            </button>
          </div>
          <button type="button" disabled={!!busy} onClick={() => void askGameAudio()}
            className="mt-1.5 h-11 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">
            {gameKind === "free" ? "让 Muse 去找免费可商用的" : "让 Muse 生成"}
          </button>
        </div>
        {schemeGroups.length > 0 && (
          <div className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
            <SectionTitle title="方案对比" info="同一描述的各个方案排在一起，逐段试听（播一段时其他自动停），看哪个合要求；合要求的点「选中这个文件」，下面就能编辑或下载它；不满意的也都留着在列表里。" />
            {schemeGroups.slice(0, 3).map((g) => (
              <div key={g.key} className="mt-2.5">
                <p className="text-xs font-bold leading-5 text-[var(--dim)]">{g.kind === "sfx" ? "音效" : "音乐"} · 描述：{g.prompt}</p>
                <div className="mt-1 space-y-1.5">
                  {g.items.map(({ audio: a, doc: d }) => (
                    <div key={a.id} className="rounded-xl bg-[var(--bg)] px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="min-w-0 flex-1 text-sm font-bold">{d.generationSchemeLabel ?? "生成方案"}
                          <span className="ml-2 text-xs font-semibold text-[var(--dim)]">
                            {d.sunnyStatus === "pending" ? "正在生成…" : d.sunnyStatus === "failed" ? "没生成出来" : `${fmtTime(d.duration || 0)}${a.id === current?.id ? " · 列表里选中的" : ""}`}{d.generationRecordingId ? ` · 配合《${titleOf(d.generationRecordingId) ?? "选中的声音"}》` : ""}
                          </span></p>
                        {a.url && a.id !== current?.id && (
                          <button type="button" className="shrink-0 rounded-lg bg-[var(--surface)] px-3 py-2 text-sm font-bold text-[var(--text)]"
                            aria-label={`选中这个文件：${a.title}`}
                            onClick={() => void pick(a.id)}>选中这个文件</button>
                        )}
                      </div>
                      {a.note && <p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">{a.note}</p>}
                      {d.sunnyStatus === "failed" && d.sunnyError && (
                        <p role="alert" className="mt-0.5 text-xs font-semibold leading-5 text-[#c62f2f] dark:text-[#ff8a8a]">{d.sunnyError}</p>
                      )}
                      {a.url && (
                        <audio controls src={a.url} preload="none" data-scheme-compare="1"
                          aria-label={`试听${d.generationSchemeLabel ?? ""}方案：${a.title}`} className="mt-1.5 h-11 w-full"
                          onPlay={(e) => document.querySelectorAll<HTMLAudioElement>("audio[data-scheme-compare]").forEach((el) => { if (el !== e.currentTarget) el.pause(); })} />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {schemeGroups.length > 3 && <p className="mt-2 text-xs text-[var(--dim)]">更早的描述不在这里排了，在上面声音列表和素材管理里都能找到。</p>}
          </div>
        )}
        <VoicePacks
          packs={state.data?.voice_packs ?? []}
          selectedId={state.data?.selected_voice_pack_id ?? null}
          speeches={soundRows.flatMap(({ audio: a, doc: d }) => d?.voicePackId
            ? [{ id: a.id, title: a.title, status: d.sunnyStatus ?? "idle", error: d.sunnyError ?? "", url: a.url }]
            : [])}
          current={current ? { id: current.id, title: current.title, url: current.url } : null}
          getBuffer={() => bufferRef.current}
          onChanged={refresh} setMsg={setMsg} setErr={setErr}
        />
        {current && doc && (<>
            {current.url && (<>
            <div className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
              <h3 className="text-sm font-bold">跟 Muse 说怎么处理</h3>
              <textarea aria-label="想让 Muse 怎么处理音频" value={request} rows={2} {...FIELDS.requestAudioEdit.prompt}
                placeholder="比如：去掉开头杂音，加一段轻音乐背景；或者直接在聊天里说话"
                onChange={(e) => setRequest(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base" />
              <button type="button" disabled={!!busy || doc.sunnyStatus === "pending"} onClick={() => void askSunny(request)}
                className="mt-1.5 h-11 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">
                {doc.sunnyStatus === "pending" ? "Muse 正在处理…" : "让 Muse 按这句处理"}
              </button>
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                <button type="button" className={`${btn} h-10`} disabled={doc.sunnyStatus === "pending"} onClick={() => void askSunny("把这段音频转成文字，全文写回音频区")}>{transcribing ? "正在转文字…" : "转文字"}</button>
                <button type="button" className={`${btn} h-10`} onClick={() => void askSunny("把这段音频配到视频区最新做好的视频上，合好的视频写回视频区")}>给最新视频配音</button>
              </div>
            </div>
            {(transcribing || doc.transcript) && (
              <section aria-label="转出来的文字" className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <h3 className="text-sm font-bold">转出来的文字</h3>
                  <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[var(--dim)]">《{current.title}》</span>
                  {doc.transcript && <span className="shrink-0 text-xs text-[var(--dim)]">{doc.transcript.length} 字{doc.transcript.length > 300 ? " · 框里上下拖看全文" : ""}</span>}
                </div>
                {transcribing && <p role="status" className="mt-1.5 text-sm font-bold">Muse 正在转文字…转好了全文就显示在这里{doc.transcript ? "，下面先是上次转的" : ""}。</p>}
                {doc.transcript && (
                  <div className="mt-1.5 max-h-[45vh] overflow-y-auto overscroll-contain rounded-xl bg-[var(--bg)] px-3 py-2.5 [-webkit-overflow-scrolling:touch]">
                    <p className="whitespace-pre-wrap break-words text-sm leading-7">{doc.transcript}</p>
                  </div>
                )}
              </section>
            )}
            <div className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
              <SectionTitle title="人声分离 · 变调" info="这些由 Muse 在云机用开源工具处理列表里选中的文件，处理好了列表里多一项、不会自动选中，原文件不动；也可以直接在聊天里说话。工具跑不动或做不出来会如实告诉你，不会拿别的东西冒充。" />
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                <button type="button" className={`${btn} h-10`} disabled={doc.sunnyStatus === "pending"} onClick={() => void askSunny("去背景音：人声分离，只要人声，背景音乐和杂音尽量去掉")}>去背景音 · 留人声</button>
                <button type="button" className={`${btn} h-10`} disabled={doc.sunnyStatus === "pending"} onClick={() => void askSunny("人声分离：只要背景音乐，去掉人声，做成伴奏")}>只要背景音乐</button>
                <button type="button" className={`${btn} h-10`} disabled={doc.sunnyStatus === "pending"} onClick={() => void askSunny("变调：男声变女声，语速不变，听得清")}>男声变女声</button>
                <button type="button" className={`${btn} h-10`} disabled={doc.sunnyStatus === "pending"} onClick={() => void askSunny("变调：女声变男声，语速不变，听得清")}>女声变男声</button>
                <button type="button" className={`${btn} h-10`} disabled={doc.sunnyStatus === "pending"} onClick={() => void askSunny("变调：音调升高 3 个半音，语速不变")}>音调升高一点</button>
                <button type="button" className={`${btn} h-10`} disabled={doc.sunnyStatus === "pending"} onClick={() => void askSunny("变调：音调降低 3 个半音，语速不变")}>音调降低一点</button>
              </div>
            </div>
            <div className="mt-3"><SectionTitle title="自己编辑选中的文件" info="改完列表里多一项新文件（WAV）、不会自动选中，原文件不动；想接着改新的，点它前面的圆圈选中它。浏览器里是简单降噪；杂音重就跟 Muse 说，云机 FFmpeg 降噪更干净。开源出处：FFmpeg（LGPL/GPL）、AudioMass（MIT）、wavesurfer.js（BSD-3）、Tone.js（MIT），只参考思路和工具，不照搬界面。" /></div>
            <div className="mt-1.5 space-y-1.5 rounded-2xl bg-[var(--surface)] p-2.5">
              <label className="flex items-center gap-2 text-sm font-bold"><span className="w-16">选区开始</span>
                <input type="range" aria-label="选区开始" min={0} max={Math.max(0.1, duration)} step={0.1} value={sel.from} className="min-w-0 flex-1"
                  onChange={(e) => setSel({ ...sel, from: Math.min(Number(e.target.value), sel.to) })} />
                <span className="w-12 text-right text-[var(--dim)]">{fmtTime(sel.from)}</span></label>
              <label className="flex items-center gap-2 text-sm font-bold"><span className="w-16">选区结束</span>
                <input type="range" aria-label="选区结束" min={0} max={Math.max(0.1, duration)} step={0.1} value={sel.to} className="min-w-0 flex-1"
                  onChange={(e) => setSel({ ...sel, to: Math.max(Number(e.target.value), sel.from) })} />
                <span className="w-12 text-right text-[var(--dim)]">{fmtTime(sel.to)}</span></label>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className={btn} onClick={() => void withBuffer((b) => sliceBuffer(b, sel.from, sel.to), "剪切保留选区")}>只留选区</button>
                <button type="button" className={btn} onClick={() => void withBuffer((b) => sliceBuffer(b, sel.from, sel.to, true), "删除选区")}>删掉选区</button>
                <label className={`${btn} flex cursor-pointer items-center`}>拼接一段
                  <input type="file" aria-label="拼接一段音频" className="sr-only" accept="audio/*" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void secondFile(f, "append"); }} /></label>
                <label className={`${btn} flex cursor-pointer items-center`}>混音 / 背景音
                  <input type="file" aria-label="混音背景音" className="sr-only" accept="audio/*" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void secondFile(f, "mix"); }} /></label>
              </div>
              {([["音量", volume, setVolume, 10, 200, "%"], ["变速", speed, setSpeed, 50, 200, "%"], ["淡入淡出", fade, setFade, 0, 5, "秒"]] as [string, number, (n: number) => void, number, number, string][]).map(([l, v, set, min, max, unit]) => (
                <label key={l} className="flex items-center gap-2 text-sm font-bold"><span className="w-16">{l}</span>
                  <input type="range" aria-label={l} min={min} max={max} step={unit === "秒" ? 0.5 : 5} value={v} className="min-w-0 flex-1" onChange={(e) => set(Number(e.target.value))} />
                  <span className="w-12 text-right text-[var(--dim)]">{v}{unit}</span></label>
              ))}
              {([["low", "低音"], ["mid", "中音"], ["high", "高音"]] as ["low" | "mid" | "high", string][]).map(([k, l]) => (
                <label key={k} className="flex items-center gap-2 text-sm font-bold"><span className="w-16">均衡{l}</span>
                  <input type="range" aria-label={`均衡${l}`} min={-12} max={12} value={eq[k]} className="min-w-0 flex-1" onChange={(e) => setEq({ ...eq, [k]: Number(e.target.value) })} />
                  <span className="w-12 text-right text-[var(--dim)]">{eq[k]}dB</span></label>
              ))}
              <div className="grid grid-cols-2 gap-1.5">
                <button type="button" className="h-10 rounded-xl bg-[#1b2537] text-sm font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]"
                  onClick={() => void withBuffer((b) => render(b, b.duration / (speed / 100), (ctx, src) => {
                    const g = ctx.createGain(); const total = b.duration / (speed / 100);
                    g.gain.setValueAtTime(fade ? 0 : volume / 100, 0);
                    if (fade) { g.gain.linearRampToValueAtTime(volume / 100, Math.min(fade, total / 2)); g.gain.setValueAtTime(volume / 100, Math.max(total / 2, total - fade)); g.gain.linearRampToValueAtTime(0, total); }
                    const low = ctx.createBiquadFilter(); low.type = "lowshelf"; low.frequency.value = 200; low.gain.value = eq.low;
                    const mid = ctx.createBiquadFilter(); mid.type = "peaking"; mid.frequency.value = 1000; mid.gain.value = eq.mid;
                    const high = ctx.createBiquadFilter(); high.type = "highshelf"; high.frequency.value = 4000; high.gain.value = eq.high;
                    src.connect(low); low.connect(mid); mid.connect(high); high.connect(g); g.connect(ctx.destination);
                  }, speed / 100), "音量/变速/淡入淡出/均衡")}>应用音量变速均衡</button>
                <button type="button" className={`${btn} h-10`}
                  onClick={() => void withBuffer((b) => render(b, b.duration, (ctx, src) => {
                    const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 90;
                    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -42; comp.ratio.value = 8;
                    src.connect(hp); hp.connect(comp); comp.connect(ctx.destination);
                  }), "降噪")}>简单降噪</button>
              </div>
            </div>
            <div className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
              <SectionTitle title="下载到本地" info="下载的是列表里选中的这个文件。WAV 和当前格式直接下载；MP3/M4A/AAC/OGG/FLAC 由 Muse 在云机转码、另存成列表里新的一项（不会自动选中），选中它再下载。" />
              <div className="mt-1.5 flex flex-wrap gap-1.5" aria-label="音频导出格式">
                {[["wav", "WAV"], ["original", "当前格式"], ["mp3", "MP3"], ["m4a", "M4A"], ["aac", "AAC"], ["ogg", "OGG"], ["flac", "FLAC"]].map(([v, l]) => (
                  <button key={v} type="button" aria-label={`导出 ${l}`} aria-pressed={format === v} className={chip(format === v)} onClick={() => setFormat(v ?? "wav")}>{l}</button>
                ))}
              </div>
              <label className="mt-2 block text-xs font-bold text-[var(--dim)]" htmlFor="audio-name">文件名</label>
              <input id="audio-name" value={fileName} maxLength={80} onChange={(e) => setFileName(e.target.value)}
                className="mt-1 h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base" />
              <button type="button" disabled={!!busy} onClick={() => void download("download")}
                className="mt-3 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">下载到本地（{format === "original" ? doc.storedFormat ?? "当前" : format.toUpperCase()}）</button>
              <button type="button" className={`${btn} mt-2 h-11 w-full`} onClick={() => void download("share")}>分享</button>
            </div>
            </>)}
        </>)}
        <div className="mt-3 pb-4"><SectionTitle title="音频区说明" info="处理音频文件：MP3、WAV、M4A、AAC、OGG、FLAC 等。主要直接跟 Muse 说话，Muse 在云机用 FFmpeg 等开源工具处理列表里选中的文件（剪切拼接、降噪、混音、转文字、转码、给视频配音），处理好了列表里多一项、不会自动选中，原始数据绝不覆盖，点新项前面的圆圈选中就能播放；也可以自己用上面的工具，同样另存新文件。波形点一下就能跳到那里听。也可以直接在聊天里跟 Muse 说话处理选中的文件。新文件先放在临时文件夹（默认 7 天后删除，处理后的跟着原文件所在的文件夹走）；想永久留，就在素材管理里移到「音频区」默认文件夹、自建文件夹或收藏。" /></div>
      </div>
      {genOpen && (
        <div className="fixed inset-0 z-20 flex items-end bg-black/45" role="dialog" aria-label="生成设置">
          <div className="max-h-[90dvh] w-full overflow-y-auto rounded-t-3xl bg-[var(--surface)] px-4 pb-safe pt-4 text-[var(--text)] sm:mx-auto sm:mb-6 sm:max-w-lg sm:rounded-3xl">
            <div className="mb-1 flex items-center gap-2">
              <h2 className="min-w-0 flex-1 truncate text-lg font-bold">生成设置</h2>
              <button type="button" aria-label="关上生成设置" onClick={() => setGenOpen(false)} className="h-9 w-9 rounded-lg bg-[var(--bg)] text-lg font-bold">×</button>
            </div>
            <div className="pb-4">
              <label className={`flex cursor-pointer items-start gap-2 rounded-xl border px-3 py-2.5 ${gen.with_recording ? "border-[var(--accent)] bg-[var(--bg)]" : "border-[var(--border)]"}`}>
                <input type="checkbox" aria-label="配合选中的声音" checked={gen.with_recording}
                  onChange={(e) => saveGen({ ...gen, with_recording: e.target.checked })} className="mt-0.5 h-5 w-5 shrink-0" />
                <span className="min-w-0">
                  <span className="block text-sm font-bold">配合选中的声音</span>
                  <span className="block text-xs leading-5 text-[var(--dim)]">默认勾上。勾着时，生成音效、生成音乐、找免费可商用都按声音列表里选中的那个文件的时长、音量和内容来配，选中的文件本身不动、新生成的另存一条；列表里没有能播放的选中文件就按描述单独做。不想配合就把勾去掉。</span>
                </span>
              </label>
              <h3 className="mt-4 text-sm font-bold">音乐生成方式<span className="ml-2 text-xs font-semibold text-[var(--dim)]">可多选，勾几个生成几首对比</span></h3>
              {schemeRows("music", MUSIC_SCHEMES)}
              <h3 className="mt-4 text-sm font-bold">音效生成方式<span className="ml-2 text-xs font-semibold text-[var(--dim)]">可多选，勾几个生成几段对比</span></h3>
              {schemeRows("sfx", SFX_SCHEMES)}
              <p className="mt-2.5 text-xs leading-5 text-[var(--dim)]">都是 Muse 在云机上用不同音色和做法合成的，不是真人演奏或真实录音。音乐没写时长默认约 30 秒、能循环。选择会记住，各设备一样；生成后描述还留着、列表里选中的还是原来那个，效果不满意回来换方案再生成，原始文件和之前的每一段都不会被覆盖，同一描述的各方案在「方案对比」里逐段试听。</p>
              <button type="button" onClick={() => setGenOpen(false)}
                className="mt-3 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)]">完成</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
