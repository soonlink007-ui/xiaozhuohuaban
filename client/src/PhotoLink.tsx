// 照片和涂画联动开关: one board-wide switch, off by default, shown only
// in 照片区 as a full row — no linkage switch lives in 涂画 itself (the AI
// one is only in AI图, and the two are mutually exclusive). It used
// to be hidden — a 底图 layer pointed at the photo itself, so editing the
// photo changed the sketch under it, usually only visible after a reopen.
// Now the state is written out in words as well as the track position, so
// nobody has to guess whether a photo operation will touch the drawing.

export type SketchLayerOption = { id: string; name: string };

/** The layer choice beside a linkage switch, shared by 照片区 and AI图.
 *  Empty is the default 底图 at the very bottom; the rest are the layers
 *  of the sketch open now, bottom to top. A saved id that sketch no
 *  longer has reads as 底图, exactly what the server does with it. */
export function LinkLayerSelect({ kind, layers, layerId, busy, onChange, fieldClass }: {
  kind: "照片" | "AI图";
  layers: SketchLayerOption[];
  layerId: string | null;
  busy: boolean;
  onChange: (layerId: string | null) => void;
  fieldClass: string;
}) {
  const value = layerId && layers.some((l) => l.id === layerId) ? layerId : "";
  const label = `${kind}联动到涂画的图层`;
  return (
    <div className="mt-3">
      <label className="block text-sm font-bold" htmlFor={kind === "照片" ? "photo-link-layer" : "ai-link-layer"}>
        {label}
      </label>
      <select
        id={kind === "照片" ? "photo-link-layer" : "ai-link-layer"}
        aria-label={label}
        value={value}
        disabled={busy}
        onChange={(e) => onChange(e.target.value || null)}
        className={`mt-1.5 h-11 w-full rounded-xl border border-[var(--border)] px-3 text-base font-semibold text-[var(--text)] disabled:opacity-50 ${fieldClass}`}
      >
        <option value="">底图（最底下，默认）</option>
        {layers.map((layer, i) => (
          <option key={layer.id} value={layer.id}>
            第{i + 1}层{i === 0 ? "（最底下）" : i === layers.length - 1 ? "（最上面）" : ""} · {layer.name}
          </option>
        ))}
      </select>
      <p className="mt-1.5 text-sm leading-6 text-[var(--dim)]">
        默认是底图，也就是最底下那一层；也可以选当前涂画的其他已有图层。联动只换选中的那个图层，其他图层包括底图都保留不动；描摹会把所选图层调成半透明。不用弹窗确认：选中图层原来有内容，只把那一层旧内容单独放进临时文件夹，不把整幅涂画扔进去，默认 7 天内能找到，原作品点撤销也能退回。这样可以在底图之上再放{kind}。联动开着时改这里，当前{kind}也会马上按新图层直接联动。
      </p>
    </div>
  );
}

function Track({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${on ? "bg-[var(--accent)]" : "bg-[var(--border)]"}`}
    >
      <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? "left-[24px]" : "left-1"}`} />
    </span>
  );
}

/** The full row in 照片区: state in words, what each side does, the layer
 *  the photo links into, and the way back to the history filed in the
 *  临时文件夹. */
export function PhotoLinkPanel({ on, busy, message, layers, layerId, onToggle, onLayerChange, onOpenTemp }: {
  on: boolean;
  busy: boolean;
  message: string;
  layers: SketchLayerOption[];
  layerId: string | null;
  onToggle: () => void;
  onLayerChange: (layerId: string | null) => void;
  onOpenTemp: () => void;
}) {
  return (
    <div className="mt-3 rounded-2xl bg-[var(--surface)] p-3">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-sm font-bold">
          照片和涂画联动
          <span className={`ml-2 ${on ? "text-[var(--accent)]" : "text-[var(--dim)]"}`}>
            {on ? "开着" : "关着（默认）"}
          </span>
        </p>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="照片和涂画联动"
          disabled={busy}
          onClick={onToggle}
          className="flex h-11 shrink-0 items-center gap-2 rounded-xl bg-[var(--bg)] px-2.5 text-sm font-bold text-[var(--text)] disabled:opacity-50"
        >
          <span>{busy ? "…" : on ? "开" : "关"}</span>
          <Track on={on} />
        </button>
      </div>
      <p className="mt-1.5 text-sm leading-6 text-[var(--dim)]">
        {on
          ? "开着时，新拍、上传、打开的照片和 Muse 改好的新版会直接导到下面选的涂画图层（默认底图、最底下），不用弹窗确认。联动只换选中的那个图层，其他图层包括底图都保留不动；选中图层原来有内容，只把那一层旧内容单独放进临时文件夹，不把整幅涂画扔进去，默认 7 天内能找到，想长留就提到其他文件夹或收藏。改已经在所选图层里的同一张，那一层跟着变、笔画不动。"
          : "关着时，拍照、上传、改照片都不会动涂画区，已经放在涂画里的那张也停在原来的样子。想把照片放过去，可以点「去涂画区编辑当前照片」或「涂画描摹」，一样进下面选的图层（默认底图、最底下）；不用弹窗：只换选中的那个图层，其他图层包括底图都保留不动；那一层原来有内容，只把那一层旧内容单独进临时文件夹。"}
      </p>
      <p className="mt-1.5 text-sm font-semibold leading-6">
        涂画的联动在照片区和 AI图之间二选一，两个开关默认都关着。打开照片联动，原来开着的 AI图单向联动会自动切成关闭；反过来打开 AI 联动，这个也会自动关闭。
      </p>
      <LinkLayerSelect
        kind="照片"
        layers={layers}
        layerId={layerId}
        busy={busy}
        onChange={onLayerChange}
        fieldClass="bg-[var(--bg)]"
      />
      {message && <p role="status" className="mt-2 rounded-xl bg-[var(--bg)] px-3 py-2.5 text-sm font-semibold leading-6">{message}</p>}
      <button
        type="button"
        onClick={onOpenTemp}
        className="mt-2 h-10 rounded-lg bg-[var(--bg)] px-3 text-sm font-bold text-[var(--text)]"
      >
        去临时文件夹选回来
      </button>
    </div>
  );
}
