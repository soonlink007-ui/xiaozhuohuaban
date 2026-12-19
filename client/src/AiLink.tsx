// AI图和涂画单向联动开关: a prompt cannot be recovered from strokes, so
// content only ever travels AI图 → 涂画. Off by default, one board-wide
// switch on the server, with the state written out in words as well as
// the track position. The picture goes into the layer chosen here —
// 底图 at the very bottom by default. No popup, and only the chosen
// layer changes: just its old content is filed in the 临时文件夹,
// every other layer — 底图 included — stays in the original work.
import { LinkLayerSelect, type SketchLayerOption } from "./PhotoLink";

export function AiLinkPanel({ on, busy, message, layers, layerId, onToggle, onLayerChange }: {
  on: boolean;
  busy: boolean;
  message: string;
  layers: SketchLayerOption[];
  layerId: string | null;
  onToggle: () => void;
  onLayerChange: (layerId: string | null) => void;
}) {
  return (
    <div className="mt-3 rounded-2xl bg-[var(--bg)] p-3">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-sm font-bold">
          AI图和涂画单向联动
          <span className={`ml-2 ${on ? "text-[var(--accent)]" : "text-[var(--dim)]"}`}>
            {on ? "开着" : "关着（默认）"}
          </span>
        </p>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="AI图和涂画单向联动"
          title={on
            ? "单向联动开着：AI图直接导到涂画所选图层，旧内容先进临时文件夹"
            : "单向联动关着（默认）：生成或点选 AI 历史都不会动涂画"}
          disabled={busy}
          onClick={onToggle}
          className="flex h-11 shrink-0 items-center gap-2 rounded-xl bg-[var(--surface)] px-2.5 text-sm font-bold text-[var(--text)] disabled:opacity-50"
        >
          <span>{busy ? "…" : on ? "开" : "关"}</span>
          <span
            aria-hidden="true"
            className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${on ? "bg-[var(--accent)]" : "bg-[var(--border)]"}`}
          >
            <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? "left-[24px]" : "left-1"}`} />
          </span>
        </button>
      </div>
      <p className="mt-1.5 text-sm leading-6 text-[var(--dim)]">
        {on
          ? "开着时，当前 AI图、新生成的和点选历史的那张会直接导到下面选的涂画图层（默认底图、最底下），不用弹窗确认。联动只换选中的那个图层，其他图层包括底图都保留不动；选中图层原来有内容，只把那一层旧内容单独放进临时文件夹，不把整幅涂画扔进去，默认 7 天内能找到，想长留就提到其他文件夹或收藏。这样可以在底图之上再放 AI图。涂画怎么改都不会反过来改 AI图、提示词或生成历史。"
          : "因为 AI图有提示词、笔画变不回提示词，联动只有 AI图 → 涂画一个方向。关着时生成或点选历史都不会动涂画；自己点「放到画板继续画」或「半透明描摹」也能导到下面选的图层（默认底图、最底下），不用弹窗：只换选中的那个图层，其他图层包括底图都保留不动；那一层原来有内容，只把那一层旧内容单独进临时文件夹，所以能在底图之上再放 AI图。"}
      </p>
      <p className="mt-1.5 text-sm font-semibold leading-6">
        涂画的联动在照片区和 AI图之间二选一，两个开关默认都关着——关着时在 AI图随便生成、点历史，都不会改动涂画。打开这个，原来开着的照片联动会自动切成关闭。
      </p>
      <LinkLayerSelect
        kind="AI图"
        layers={layers}
        layerId={layerId}
        busy={busy}
        onChange={onLayerChange}
        fieldClass="bg-[var(--surface)]"
      />
      {message && <p role="status" className="mt-2 rounded-xl bg-[var(--surface)] px-3 py-2.5 text-sm font-semibold leading-6">{message}</p>}
    </div>
  );
}
