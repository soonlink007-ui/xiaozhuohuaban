import { useEffect, useRef, useState } from "react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { bytesToBase64 } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";
import { DeleteButton, trashDaysText } from "./DeleteButton";
import { extractVoicePack, type VoicePackFeatures } from "./voicePack";
const FIELDS = actionFields<typeof Actions>();

// 音色包: extract a voice once (seconds, in the browser — see
// voicePack.ts), keep it as one file in 素材管理 音频区/音色, then just
// pick a pack and type. The original recording is never needed again
// and the extraction is never repeated; the part that takes time is
// each synthesis on the cloud machine, and the card says so plainly.
type Pack = ApiResponse<typeof api, "getAudioState">["voice_packs"][number];
export type VoiceSpeech = { id: number; title: string; status: string; error: string; url: string | null };

const btn = "rounded-lg bg-[var(--bg)] px-2.5 py-1.5 text-sm font-bold text-[var(--text)] disabled:opacity-40";
const fmtWhen = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

function PackTitle({ info }: { info: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="flex items-center gap-1.5">
        <h3 className="text-sm font-bold">音色包 · 选取音色念文字</h3>
        <button type="button" aria-label="音色包的说明" aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-xs font-bold ${open ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--border)] text-[var(--dim)]"}`}>?</button>
      </div>
      {open && <p className="mt-1 text-xs leading-5 text-[var(--dim)]">{info}</p>}
    </>
  );
}

export function VoicePacks({ packs, selectedId, speeches, current, getBuffer, onChanged, setMsg, setErr }: {
  packs: Pack[];
  selectedId: number | null;
  speeches: VoiceSpeech[];
  current: { id: number; title: string; url: string | null } | null;
  getBuffer: () => AudioBuffer | null;
  onChanged: () => Promise<void>;
  setMsg: (s: string) => void;
  setErr: (s: string) => void;
}) {
  const [name, setName] = useState("");
  const [referenceText, setReferenceText] = useState("");
  const [consent, setConsent] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState("");
  const [previewId, setPreviewId] = useState<number | null>(null);
  const previewRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => { previewRef.current?.pause(); }, []);
  // A sensible pack name follows the picked sound until the user types.
  const namedFor = useRef<number | null>(null);
  useEffect(() => {
    if (current && namedFor.current !== current.id) {
      namedFor.current = current.id;
      setName(`${current.title}的音色`.slice(0, 80));
      setReferenceText("");
    }
  }, [current]);
  const selected = packs.find((p) => p.id === selectedId) ?? packs[0] ?? null;
  const latest = speeches[0];

  const pick = async (id: number) => {
    if (id === selected?.id) return;
    setErr("");
    try { await api.selectVoicePack({ id }); await onChanged(); }
    catch { setErr("这个音色包没选上，请再点一次。"); }
  };
  const make = async () => {
    if (!current?.url) { setErr("先在上面声音列表里选中一段本人或家人说话的声音。"); return; }
    if (!name.trim()) { setErr("先给音色包起个名字。"); return; }
    if (!consent) { setErr("要先勾上同意：声音本人同意了才能提取音色。"); return; }
    setBusy("正在提取音色，几秒就好…"); setErr("");
    const started = Date.now();
    try {
      let buf = getBuffer();
      if (!buf) {
        const ctx = new AudioContext();
        try { buf = await ctx.decodeAudioData(await (await fetch(current.url)).arrayBuffer()); }
        finally { void ctx.close(); }
      }
      const voice = await extractVoicePack(buf);
      const r = await api.createVoicePack({
        name: name.trim(), sourceTitle: current.title.slice(0, 80),
        referenceText: referenceText.trim(), duration: voice.duration,
        sampleRate: voice.sampleRate, features: voice.features,
        audioBase64: bytesToBase64(new Uint8Array(await voice.blob.arrayBuffer())),
        mimeType: "audio/wav", consent: true,
      });
      await onChanged();
      const took = Math.max(1, Math.round((Date.now() - started) / 1000));
      setMsg(`音色包《${r.pack.name}》做好了，提取只用了约 ${took} 秒：挑了《${current.title}》里最清楚的约 ${Math.round(voice.duration)} 秒人声清好封进包里${voice.features.pitchMedianHz ? `，音高约 ${voice.features.pitchMedianHz} Hz` : ""}。它是一个文件，放在素材管理「音频区」下面的「音色」子文件夹里、永久保存，已经选中它了。以后不用保留原声、不用每次提取：直接选这个音色包，输入文字就可以念。`);
    } catch (e) { setErr(e instanceof Error ? e.message : "音色包没做出来，请再试一次。"); }
    finally { setBusy(""); }
  };
  const read = async () => {
    if (!selected) { setErr("先制作或选取一个音色包。"); return; }
    if (!text.trim()) { setErr("先写要这个音色念的文字。"); return; }
    setBusy("正在发给 Muse…"); setErr("");
    try {
      const r = await api.requestVoicePackSpeech({ packId: selected.id, text: text.trim() });
      await onChanged();
      setMsg(r.ok
        ? `Muse 正在云机用音色包《${selected.name}》念这段字，不用原声、不用重新提取。慢的是这一步合成：云机第一次装合成工具可能要等好一会儿，装好以后再念就快得多；念好了是声音列表里新的一条、不会自动选中，音色包原样留着可以反复用。`
        : "念文字的任务没发出去，音色包还留着，请再试一次。");
    } catch (e) { setErr(e instanceof Error ? e.message : "念文字的任务没发出去，请再试一次。"); }
    finally { setBusy(""); }
  };
  const download = async (pack: Pack) => {
    setErr("");
    try {
      const { pack: whole } = await api.exportVoicePack({ id: pack.id });
      const blob = new Blob([JSON.stringify(whole)], { type: "application/json" });
      const url = URL.createObjectURL(blob); const a = document.createElement("a");
      a.href = url; a.download = `${pack.name.replace(/[\\/:*?"<>|]/g, "") || "音色包"}.音色包.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      setMsg(`音色包《${pack.name}》整包下载好了（一个文件）。以后点「导入音色包」能整包导回来接着用。`);
    } catch (e) { setErr(e instanceof Error ? e.message : "这个音色包没导出来，请再试一次。"); }
  };
  const importPack = async (file: File) => {
    setBusy("正在导入音色包…"); setErr("");
    try {
      const raw = JSON.parse(await file.text()) as {
        format?: string; name?: string; sourceTitle?: string; referenceText?: string;
        duration?: number; sampleRate?: number; consentAt?: string;
        features?: VoicePackFeatures; mimeType?: string; audioBase64?: string;
      };
      if (raw.format !== "xiaozhuo-voice-pack" || !raw.audioBase64 || !raw.features || !raw.duration || !raw.sampleRate) {
        throw new Error("这个文件不是小卓画板的音色包，选下载过的「.音色包.json」文件。");
      }
      if (!raw.consentAt) throw new Error("这个音色包里没有同意记录，不能导入；从声音重新制作一个吧。");
      const r = await api.createVoicePack({
        name: (raw.name || "导入的音色包").slice(0, 80),
        sourceTitle: (raw.sourceTitle ?? "").slice(0, 80),
        referenceText: (raw.referenceText ?? "").slice(0, 1000),
        duration: raw.duration, sampleRate: raw.sampleRate, features: raw.features,
        audioBase64: raw.audioBase64, mimeType: raw.mimeType || "audio/wav", consent: true,
      });
      await onChanged();
      setMsg(`音色包《${r.pack.name}》导回来了，放在素材管理「音频区 / 音色」里，已经选中它，输入文字就可以念。`);
    } catch (e) { setErr(e instanceof Error ? e.message : "这个音色包没导进来，请再试一次。"); }
    finally { setBusy(""); }
  };
  const togglePreview = (pack: Pack) => {
    if (!pack.reference_url) return;
    if (previewId === pack.id) { previewRef.current?.pause(); setPreviewId(null); return; }
    previewRef.current?.pause();
    const el = new Audio(pack.reference_url);
    previewRef.current = el;
    el.onended = () => setPreviewId((cur) => (cur === pack.id ? null : cur));
    void el.play().then(() => setPreviewId(pack.id)).catch(() => setErr("包里的参考声没播出来，请再试一次。"));
  };
  const remove = async (pack: Pack) => {
    setErr("");
    try {
      const r = await api.deleteDrawing({ id: pack.id });
      if (previewId === pack.id) { previewRef.current?.pause(); setPreviewId(null); }
      await onChanged();
      setMsg(`音色包《${pack.name}》删进临时文件夹（垃圾桶）了，已经念出来的声音都还在；${trashDaysText(r.retention_days)}，去素材管理临时文件夹点开就能找回，勾选后一键放到相应的目录就转回「音频区 / 音色」。`);
    } catch { setErr("这个音色包没删掉，请再试一次。"); }
  };

  return (
    <div className="mt-2 rounded-2xl bg-[var(--surface)] p-2.5">
      <PackTitle info="提取快不快？制作音色包只要几秒：画板在手机上挑出选中声音里最清楚的一段人声（最多 30 秒）、清干净、量出音高这些特征封进包里，不用训练模型。慢的是念文字那一步合成，云机第一次装合成工具可能要等好一会儿，装好以后再念就快得多。说实话：现在的音色合成工具都是靠一小段参考声认人的（纯特征数据只对某一个模型有用、换个工具就废了），所以包里封着那段处理过的参考声和量出的特征——但原声文件从此不用保留，也不用每次重新提取，直接选音色包输入文字就可以念。音色包是一个文件，放在素材管理「音频区」下面的「音色」子文件夹里、永久保存，能整包下载备份、再导回来；删进临时文件夹的，勾选后一键放到相应的目录就转回「音频区 / 音色」。只做本人或家人的声音、必须声音本人同意，不得冒充真人、名人或拿去骗人。云机工具装不上或跑不动会如实写清原因，绝不拿通用语音变个调冒充这个音色。" />
      {packs.length === 0
        ? <p className="mt-1.5 text-sm text-[var(--dim)]">还没有音色包。在上面声音列表里选中一段本人或家人说话的声音（安静、几十秒最好），下面几秒就能做一个；以后直接选音色包念文字，不用原声。</p>
        : (
          <div role="radiogroup" aria-label="选取音色包，多选一"
            className="mt-1.5 max-h-[220px] space-y-1 overflow-y-auto overscroll-contain rounded-xl border border-[var(--border)] p-1.5 [-webkit-overflow-scrolling:touch]">
            {packs.map((pack) => {
              const picked = pack.id === selected?.id;
              return (
                <div key={pack.id} className={`flex flex-wrap items-center gap-1.5 rounded-lg border px-2 py-1.5 ${picked ? "border-[var(--accent)] bg-[var(--bg)]" : "border-[var(--border)]"}`}>
                  <label className="flex min-w-0 flex-1 basis-[260px] cursor-pointer items-center gap-2">
                    <input type="radio" name="voice-pack" aria-label={`选取音色包：${pack.name}`}
                      checked={picked} onChange={() => void pick(pack.id)}
                      className={`h-6 w-6 shrink-0 cursor-pointer appearance-none rounded-full border-2 bg-[var(--surface)] ${picked ? "border-[var(--accent)]" : "border-[var(--dim)]"}`}
                      style={picked ? { background: "radial-gradient(circle, var(--accent) 0 5px, var(--surface) 6px)" } : undefined} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold">{pack.favorite ? "★ " : ""}{pack.name}
                        {picked && <span className="ml-2 text-xs font-bold text-[var(--accent)]">选中的音色</span>}</span>
                      <span className="block truncate text-xs leading-5 text-[var(--dim)]">
                        音色包 · 参考声 {Math.round(pack.duration)} 秒
                        {pack.features.pitchMedianHz ? ` · 音高约 ${pack.features.pitchMedianHz} Hz` : ""}
                        {pack.source_title ? ` · 由《${pack.source_title}》提取` : ""}
                        {` · ${fmtWhen(pack.created_at)}`}
                      </span>
                    </span>
                  </label>
                  {pack.reference_url && (
                    <button type="button" className={btn}
                      aria-label={`${previewId === pack.id ? "停止试听" : "试听参考声"}：${pack.name}`}
                      onClick={() => togglePreview(pack)}>{previewId === pack.id ? "停止" : "试听"}</button>
                  )}
                  <button type="button" className={btn} aria-label={`下载音色包：${pack.name}`}
                    onClick={() => void download(pack)}>下载包</button>
                  <DeleteButton label="删除" ariaLabel={`删除音色包《${pack.name}》`} onDelete={() => remove(pack)} />
                </div>
              );
            })}
          </div>
        )}
      {selected && (
        <>
          <textarea aria-label="要选中的音色包念的文字" value={text} rows={2} {...FIELDS.requestVoicePackSpeech.text}
            placeholder={`要《${selected.name}》念的文字，比如游戏里的台词`}
            onChange={(e) => setText(e.target.value)}
            className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base" />
          <button type="button" disabled={!!busy} onClick={() => void read()}
            className="mt-1.5 h-11 w-full rounded-xl bg-[#1b2537] text-base font-bold text-white disabled:opacity-50 dark:bg-[#eef2f8] dark:text-[#1b2537]">
            用选中的音色包念这段字
          </button>
        </>
      )}
      {latest && latest.status === "pending" && (
        <p role="status" className="mt-1.5 text-sm font-bold">Muse 正在云机合成《{latest.title}》…第一次装工具会慢一些，好了在声音列表里能试听。</p>
      )}
      {latest && latest.status === "failed" && latest.error && (
        <p role="alert" className="mt-1.5 text-sm font-semibold text-[#c62f2f] dark:text-[#ff8a8a]">《{latest.title}》没念出来：{latest.error}</p>
      )}
      {latest && latest.status !== "pending" && latest.status !== "failed" && latest.url && (
        <div className="mt-1.5">
          <p className="text-xs font-bold text-[var(--dim)]">最近念好的：{latest.title}</p>
          <audio controls src={latest.url} preload="none" aria-label={`试听最近念好的：${latest.title}`} className="mt-1 h-11 w-full" />
        </div>
      )}
      <div className="mt-3 border-t border-[var(--border)] pt-2.5">
        <h4 className="text-sm font-bold">制作音色包</h4>
        {current?.url ? (
          <>
            <p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">从声音列表里选中的《{current.title}》提取，几秒就好；原声一点不动，做完原声删掉也能用音色包。</p>
            <input aria-label="音色包的名字" value={name} {...FIELDS.createVoicePack.name}
              placeholder="音色包的名字，比如：小宝的音色"
              onChange={(e) => setName(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base" />
            <input aria-label="录音里说的话，可选" value={referenceText} {...FIELDS.createVoicePack.referenceText}
              placeholder="录音里说的话（可选，写了合成更准）"
              onChange={(e) => setReferenceText(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base" />
            <label className="mt-2 flex items-start gap-2 text-sm font-semibold">
              <input type="checkbox" aria-label="这段声音是本人或家人的，声音本人已经同意这样用，不会冒充别人" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 h-5 w-5 shrink-0" />
              <span>这段声音是本人或家人的，声音本人已经同意这样用，不会冒充别人</span>
            </label>
            <button type="button" disabled={!!busy} onClick={() => void make()}
              className="mt-1.5 h-11 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">
              {busy || "提取选中声音的音色，制作音色包"}
            </button>
          </>
        ) : (
          <p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">先在上面声音列表里选中一段本人或家人说话的声音，这里就能从它制作音色包。已经做好的音色包不用原声，上面直接选就能念。</p>
        )}
        <label className={`${btn} mt-2 inline-flex h-10 cursor-pointer items-center`}>
          导入音色包
          <input type="file" aria-label="导入音色包" className="sr-only" accept=".json,application/json"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void importPack(f); }} />
        </label>
      </div>
    </div>
  );
}
