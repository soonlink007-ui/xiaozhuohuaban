import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
activeFrame,
blankCells,
clonePixel,
pixelCellsCanvas,
pixelFrameCells,
syncPixel,
uid,
type PixelDoc,
} from "./drawing";
import {
PALETTES,
colorRamp,
outlinePixel,
transformPixel,
type DitherPattern,
type Symmetry,
type Transform,
} from "./pixelTools";

type Props = {
  doc: PixelDoc;
  color: string;
  symmetry: Symmetry;
  pixelPerfect: boolean;
  onion: boolean;
  ditherPattern: DitherPattern;
  onColor: (color: string) => void;
  onSymmetry: (v: Symmetry) => void;
  onPixelPerfect: (v: boolean) => void;
  onOnion: (v: boolean) => void;
  onDitherPattern: (v: DitherPattern) => void;
  onPickTool: (tool: "dither" | "replace") => void;
  onCommit: (doc: PixelDoc) => void;
  onChange: (doc: PixelDoc) => void;
  onExportGif: () => void;
  onNotice: (text: string) => void;
};

const btn = "rounded-lg bg-[var(--bg)] px-2.5 py-1 text-xs font-bold text-[var(--text)] disabled:opacity-35";
const activeBtn = "rounded-lg bg-[#1b2537] px-2.5 py-1 text-xs font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]";

function Group({ title, children, open = false }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details open={open} className="border-t border-[var(--border)] py-1">
      <summary className="flex cursor-pointer items-center py-1.5 text-sm font-bold">{title}</summary>
      <div className="space-y-2 pb-2">{children}</div>
    </details>
  );
}

function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" aria-pressed={value} className={value ? activeBtn : btn} onClick={() => onChange(!value)}>
      {label}{value ? " · 开" : ""}
    </button>
  );
}

export function PixelToolsSheet(p: Props) {
  const [palette, setPalette] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [preview, setPreview] = useState(p.doc.frameIndex);
  const frame = activeFrame(p.doc);

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => setPreview((v) => (v + 1) % p.doc.frames.length), 180);
    return () => clearInterval(t);
  }, [playing, p.doc.frames.length]);

  const thumb = (index: number) =>
    pixelCellsCanvas(pixelFrameCells(p.doc, index), p.doc.size, Math.max(1, Math.round(256 / p.doc.size)), true).toDataURL();
  const tile = useMemo(
    () => pixelCellsCanvas(p.doc.cells, p.doc.size, Math.max(1, Math.round(256 / p.doc.size)), true).toDataURL(),
    [p.doc],
  );
  const ramp = colorRamp(p.color);

  const edit = (fn: (doc: PixelDoc) => void, commit = true) => {
    const next = clonePixel(p.doc);
    fn(next);
    (commit ? p.onCommit : p.onChange)(syncPixel(next));
  };

  return (
    <div>
      <Group title="对称、线条和填充" open>
        <div className="flex flex-wrap gap-1.5">
          <Toggle label="左右对称" value={p.symmetry.x} onChange={(x) => p.onSymmetry({ ...p.symmetry, x })} />
          <Toggle label="上下对称" value={p.symmetry.y} onChange={(y) => p.onSymmetry({ ...p.symmetry, y })} />
          <Toggle label="像素完美" value={p.pixelPerfect} onChange={p.onPixelPerfect} />
        </div>
        <p className="text-xs text-[var(--dim)]">像素完美会去掉斜线多余的拐点；对称打开后画一边，另一边自己跟上。</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-bold text-[var(--dim)]">抖动图案</span>
          {([["dots", "稀疏"], ["checker", "棋盘"], ["dense", "密集"]] as [DitherPattern, string][]).map(([v, label]) => (
            <button key={v} type="button" aria-pressed={p.ditherPattern === v} className={p.ditherPattern === v ? activeBtn : btn} onClick={() => p.onDitherPattern(v)}>
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={btn} onClick={() => p.onPickTool("dither")}>抖动填充</button>
          <button type="button" className={btn} onClick={() => p.onPickTool("replace")}>同色替换</button>
          <button
            type="button"
            className={btn}
            onClick={() => {
              p.onCommit(outlinePixel(p.doc, p.color));
              p.onNotice("当前层的轮廓描好了，用的是当前颜色");
            }}
          >
            一键描边
          </button>
        </div>
      </Group>

      <Group title="调色板和明暗色阶">
        <div className="flex flex-wrap gap-1.5">
          {PALETTES.map((item, i) => (
            <button key={item.name} type="button" aria-pressed={palette === i} className={palette === i ? activeBtn : btn} onClick={() => setPalette(i)}>
              {item.name}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-8 gap-1.5">
          {(PALETTES[palette]?.colors ?? []).map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`${PALETTES[palette]?.name ?? ""}颜色 ${c}`}
              aria-pressed={p.color === c}
              className={`h-8 rounded-lg border border-[var(--border)] ${p.color === c ? "ring-2 ring-[#e4572e]" : ""}`}
              style={{ backgroundColor: c }}
              onClick={() => p.onColor(c)}
            />
          ))}
        </div>
        <p className="text-xs font-bold text-[var(--dim)]">当前颜色的深浅</p>
        <div className="grid grid-cols-7 gap-1.5">
          {ramp.map((c, i) => (
            <button
              key={c}
              type="button"
              aria-label={`色阶第 ${i + 1} 档 ${c}`}
              className="h-8 rounded-lg border border-[var(--border)]"
              style={{ backgroundColor: c }}
              onClick={() => p.onColor(c)}
            />
          ))}
        </div>
      </Group>

      <Group title="当前层移动、翻转、旋转">
        <div className="flex flex-wrap gap-1.5">
          {([
            ["left", "左移一格"], ["right", "右移一格"], ["up", "上移一格"], ["down", "下移一格"],
            ["flipH", "左右翻转"], ["flipV", "上下翻转"], ["rotate", "旋转 90°"],
          ] as [Transform, string][]).map(([op, label]) => (
            <button key={op} type="button" className={btn} onClick={() => p.onCommit(transformPixel(p.doc, op))}>{label}</button>
          ))}
        </div>
        <p className="text-xs text-[var(--dim)]">只动当前层，其他层不动。移动时出边的一格会从另一边回来，做平铺图案很方便。</p>
      </Group>

      <Group title={`帧动画 · ${p.doc.frames.length} 帧`}>
        <div className="grid grid-cols-5 gap-1.5">
          {p.doc.frames.map((f, i) => (
            <button
              key={f.id}
              type="button"
              aria-label={`第 ${i + 1} 帧`}
              aria-pressed={p.doc.frameIndex === i}
              className={`overflow-hidden rounded-lg border-2 ${p.doc.frameIndex === i ? "border-[#e4572e]" : "border-[var(--border)]"}`}
              onClick={() => {
                setPreview(i);
                edit((d) => { d.frameIndex = i; d.layerIndex = Math.min(d.layerIndex, activeFrame(d).layers.length - 1); }, false);
              }}
            >
              <img src={thumb(i)} alt="" className="aspect-square w-full bg-white [image-rendering:pixelated]" />
              <span className="block py-0.5 text-xs font-bold">{i + 1}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            className={btn}
            disabled={p.doc.frames.length >= 24}
            onClick={() => edit((d) => {
              d.frames.splice(d.frameIndex + 1, 0, { id: uid(), layers: [{ id: uid(), name: "图层 1", visible: true, cells: blankCells(d.size) }] });
              d.frameIndex += 1;
              d.layerIndex = 0;
            })}
          >
            加一帧
          </button>
          <button
            type="button"
            className={btn}
            disabled={p.doc.frames.length >= 24}
            onClick={() => edit((d) => {
              const copy = JSON.parse(JSON.stringify(activeFrame(d))) as typeof frame;
              copy.id = uid();
              copy.layers.forEach((l) => { l.id = uid(); });
              d.frames.splice(d.frameIndex + 1, 0, copy);
              d.frameIndex += 1;
            })}
          >
            复制帧
          </button>
          <button
            type="button"
            className={btn}
            disabled={p.doc.frames.length <= 1}
            onClick={() => edit((d) => { d.frames.splice(d.frameIndex, 1); d.frameIndex = Math.max(0, d.frameIndex - 1); })}
          >
            删帧
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Toggle label="洋葱皮" value={p.onion} onChange={p.onOnion} />
          <button type="button" className={playing ? activeBtn : btn} onClick={() => setPlaying(!playing)}>
            {playing ? "停下" : "播放预览"}
          </button>
          <button type="button" className={btn} onClick={p.onExportGif}>导出 GIF 动画</button>
        </div>
        <img
          src={thumb(Math.min(preview, p.doc.frames.length - 1))}
          alt="帧动画预览"
          className="mx-auto aspect-square w-40 rounded-lg border border-[var(--border)] bg-white [image-rendering:pixelated]"
        />
      </Group>

      <Group title="平铺预览">
        <div className="mx-auto grid w-60 grid-cols-3 overflow-hidden rounded-lg border border-[var(--border)]">
          {Array.from({ length: 9 }, (_, i) => (
            <img key={i} src={tile} alt={i === 0 ? "图案平铺重复效果" : ""} className="aspect-square w-full bg-white [image-rendering:pixelated]" />
          ))}
        </div>
        <p className="text-center text-xs text-[var(--dim)]">看图案上下左右接起来顺不顺。</p>
      </Group>
    </div>
  );
}
