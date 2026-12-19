import { useEffect, useRef, useState } from "react";
// Circular colour wheel from the open-source iro.js (@jaames/iro 5.5.2,
// Mozilla Public License 2.0, https://iro.js.org) — used as a library,
// licence and credit kept here and in the picker itself. Imported on
// demand when the wheel first opens, so it costs nothing at board startup.
import type iro from "@jaames/iro";

const QUICK = [
  { name: "黑色", v: "#1b2537" }, { name: "白色", v: "#ffffff" },
  { name: "肤色", v: "#f2c29b" }, { name: "棕色", v: "#8a5a33" },
  { name: "红色", v: "#e23b3b" }, { name: "黄色", v: "#f2c230" },
  { name: "绿色", v: "#2e9e5b" }, { name: "蓝色", v: "#2f6fd0" },
];

/** One compact button everywhere a colour is picked. Tapping it opens a
 *  round colour wheel: slide a finger around the circle and the colour
 *  under the finger shows large beside it; lifting the finger confirms
 *  that colour and closes. Nothing colour-shaped lives in a toolbar. */
export function ColorButton({ color, onColor, label = "选颜色", compact = false }: {
  color: string; onColor: (c: string) => void; label?: string; compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState(color);
  const hostRef = useRef<HTMLDivElement>(null);
  const onColorRef = useRef(onColor);
  onColorRef.current = onColor;
  // The brightness strip under the wheel is for adjusting first, so lifting
  // a finger off it does not close; lifting off the circle confirms.
  const fromSliderRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    const host = hostRef.current;
    if (!host) return;
    setPreview(color);
    let cancelled = false;
    void import("@jaames/iro").then((m) => {
      if (cancelled) return;
      const iro = m.default;
      const width = Math.max(180, Math.min(248, window.innerWidth - 148));
      const picker = iro.ColorPicker(host, {
        width,
        color,
        margin: 14,
        handleRadius: 11,
        borderWidth: 1,
        borderColor: "#ccd6e2",
        layout: [
          { component: iro.ui.Wheel },
          { component: iro.ui.Slider, options: { sliderType: "value" } },
        ],
      });
      picker.on("color:change", (c: iro.Color) => setPreview(c.hexString));
      picker.on("input:end", (c: iro.Color) => {
        if (fromSliderRef.current) { fromSliderRef.current = false; return; }
        onColorRef.current(c.hexString);
        setOpen(false);
      });
    });
    return () => { cancelled = true; host.innerHTML = ""; };
    // The wheel is built once per opening, from the colour at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const confirm = (c: string) => { onColor(c); setOpen(false); };

  return (
    <>
      <button
        type="button"
        aria-label={`${label}，当前颜色 ${color}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className={`flex shrink-0 items-center gap-1.5 rounded-xl bg-[var(--bg)] font-bold text-[var(--text)] ${compact ? "h-9 w-10 justify-center" : "h-10 px-3 text-sm"}`}
      >
        <span
          aria-hidden="true"
          className={`${"h-6 w-6"} shrink-0 rounded-full border-2 border-white shadow-[0_0_0_1.5px_var(--border)]`}
          style={{ backgroundColor: color }}
        />
        {!compact && label}
      </button>
      {open && (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/45 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label="圆形选颜色"
          onClick={() => setOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-t-3xl bg-[var(--surface)] px-4 pb-safe pt-3 text-[var(--text)] shadow-2xl sm:rounded-3xl sm:pb-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center">
              <h2 className="flex-1 text-base font-bold">选颜色</h2>
              <button type="button" className="h-9 rounded-lg bg-[var(--bg)] px-3 text-sm font-bold" onClick={() => setOpen(false)}>
                取消
              </button>
            </div>
            <p className="mt-0.5 text-xs text-[var(--dim)]">手指在圆圈里滑，旁边就是现在的颜色，松手就选好了。太暗或太亮，先拉下面的明暗条。</p>
            <div className="mt-2 flex items-start justify-center gap-3">
              <div
                ref={hostRef}
                className="touch-none select-none"
                aria-label="颜色圆圈，滑动选颜色，松手确定"
                onPointerDownCapture={(e) => {
                  fromSliderRef.current = !!(e.target as HTMLElement).closest(".IroSlider");
                }}
              />
              <div className="flex w-[76px] shrink-0 flex-col items-center gap-1.5 pt-2">
                <div
                  aria-hidden="true"
                  className="h-[72px] w-[72px] rounded-2xl border border-[var(--border)]"
                  style={{ backgroundColor: preview }}
                />
                <p role="status" className="text-center text-xs font-bold leading-tight">
                  现在的颜色<br />{preview.toUpperCase()}
                </p>
                <button
                  type="button"
                  className="h-10 w-full rounded-xl bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)]"
                  onClick={() => confirm(preview)}
                >
                  就这个
                </button>
              </div>
            </div>
            <div className="mt-3 flex items-center gap-1.5" aria-label="常用颜色">
              {QUICK.map((c) => (
                <button
                  key={c.v}
                  type="button"
                  aria-label={c.name}
                  onClick={() => confirm(c.v)}
                  className="h-9 min-w-0 flex-1 rounded-full border border-[var(--border)]"
                  style={{ backgroundColor: c.v }}
                />
              ))}
            </div>
            <p className="mt-2.5 text-[10px] leading-4 text-[var(--dim)]">圆形色轮：开源 iro.js（@jaames/iro，MPL-2.0）。</p>
          </div>
        </div>
      )}
    </>
  );
}
