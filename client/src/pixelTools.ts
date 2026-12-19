// Pixel-art tools in the spirit of open pixel editors, written from scratch:
// symmetry, pixel-perfect strokes, dithering, outline, palettes, ramps,
// colour replacement and current-layer transforms. Every edit here acts on
// the selected layer only.
import {
activeLayer,
blankCells,
floodRegion,
withActiveCells,
type PixelDoc,
} from "./drawing";

export type Cell = [number, number];
export type Symmetry = { x: boolean; y: boolean };
export type DitherPattern = "checker" | "dots" | "dense";

export const PALETTES: { name: string; colors: string[] }[] = [
  {
    name: "复古游戏",
    colors: ["#1a1c2c", "#5d275d", "#b13e53", "#ef7d57", "#ffcd75", "#a7f070", "#38b764", "#257179", "#29366f", "#3b5dc9", "#41a6f6", "#73eff7", "#f4f4f4", "#94b0c2", "#566c86", "#333c57"],
  },
  {
    name: "肤色",
    colors: ["#3b2218", "#5c3826", "#7c4a2d", "#9c6644", "#b9835a", "#d19a6b", "#e0ac7e", "#efc096", "#f6d2ae", "#fbe3c8", "#c96f5a", "#e28a76"],
  },
  {
    name: "自然",
    colors: ["#14261a", "#1f4029", "#2e6b3e", "#43965a", "#6fbf73", "#a8dd8f", "#e5f2b0", "#6b4a2f", "#96683f", "#c49a63", "#3a6ea5", "#7db8dd", "#d9eef5"],
  },
  {
    name: "糖果",
    colors: ["#40204d", "#7b2d8b", "#c93a8f", "#f06ba8", "#ffb3c9", "#ffd93d", "#ff9f43", "#ee5253", "#10ac84", "#1dd1a1", "#54a0ff", "#c8d6e5"],
  },
  {
    name: "灰阶",
    colors: ["#000000", "#222222", "#444444", "#666666", "#888888", "#aaaaaa", "#cccccc", "#e6e6e6", "#ffffff"],
  },
];

function hexToHsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return [h, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
  const f = (p: number, q: number, t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const rgb = s === 0 ? [l, l, l] : [f(p, q, h + 1 / 3), f(p, q, h), f(p, q, h - 1 / 3)];
  return `#${rgb.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** Dark-to-light ramp around one colour, for shading a character. */
export function colorRamp(hex: string): string[] {
  const [h, s] = hexToHsl(/^#[0-9a-f]{6}$/i.test(hex) ? hex : "#2f6fd0");
  return [0.14, 0.26, 0.38, 0.5, 0.63, 0.76, 0.88].map((l) => hslToHex(h, Math.min(1, s), l));
}

export function lineCells(a: Cell, b: Cell): Cell[] {
  const out: Cell[] = [];
  let [x, y] = a;
  const dx = Math.abs(b[0] - x);
  const dy = -Math.abs(b[1] - y);
  const sx = x < b[0] ? 1 : -1;
  const sy = y < b[1] ? 1 : -1;
  let err = dx + dy;
  for (let guard = 0; guard < 512; guard++) {
    out.push([x, y]);
    if (x === b[0] && y === b[1]) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
  return out;
}

/** Drop the spare corner pixel wherever a stroke turns an L into a diagonal. */
export function pixelPerfectCells(points: Cell[]): Cell[] {
  const out: Cell[] = [];
  points.forEach((point) => {
    const last = out[out.length - 1];
    if (last && last[0] === point[0] && last[1] === point[1]) return;
    out.push(point);
    if (out.length < 3) return;
    const prev = out[out.length - 3];
    const cur = out[out.length - 2];
    const after = out[out.length - 1];
    if (
      prev && cur && after &&
      Math.abs(prev[0] - after[0]) === 1 && Math.abs(prev[1] - after[1]) === 1 &&
      Math.abs(prev[0] - cur[0]) + Math.abs(prev[1] - cur[1]) === 1 &&
      Math.abs(after[0] - cur[0]) + Math.abs(after[1] - cur[1]) === 1
    ) {
      out.splice(out.length - 2, 1);
    }
  });
  return out;
}

export function mirrorCells(points: Cell[], size: number, sym: Symmetry): Cell[] {
  const out: Cell[] = [];
  const seen = new Set<string>();
  const add = (x: number, y: number) => {
    const k = `${x},${y}`;
    if (!seen.has(k) && x >= 0 && y >= 0 && x < size && y < size) {
      seen.add(k);
      out.push([x, y]);
    }
  };
  points.forEach(([x, y]) => {
    add(x, y);
    if (sym.x) add(size - 1 - x, y);
    if (sym.y) add(x, size - 1 - y);
    if (sym.x && sym.y) add(size - 1 - x, size - 1 - y);
  });
  return out;
}

function ditherOn(x: number, y: number, pattern: DitherPattern): boolean {
  if (pattern === "checker") return (x + y) % 2 === 0;
  if (pattern === "dots") return x % 2 === 0 && y % 2 === 0;
  return !(x % 2 === 1 && y % 2 === 1);
}

export function ditherFill(doc: PixelDoc, x: number, y: number, color: string, pattern: DitherPattern): PixelDoc {
  const cells = [...activeLayer(doc).cells];
  floodRegion(cells, doc.size, x, y).forEach((i) => {
    if (ditherOn(i % doc.size, Math.floor(i / doc.size), pattern)) cells[i] = color;
  });
  return withActiveCells(doc, cells);
}

/** One-pixel outline around everything drawn in the current layer only. */
export function outlinePixel(doc: PixelDoc, color: string): PixelDoc {
  const cells = [...activeLayer(doc).cells];
  const flat = activeLayer(doc).cells;
  for (let y = 0; y < doc.size; y++) {
    for (let x = 0; x < doc.size; x++) {
      if (flat[y * doc.size + x]) continue;
      const near = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]].some(([dx, dy]) => {
        const nx = x + (dx ?? 0);
        const ny = y + (dy ?? 0);
        return nx >= 0 && ny >= 0 && nx < doc.size && ny < doc.size && Boolean(flat[ny * doc.size + nx]);
      });
      if (near) cells[y * doc.size + x] = color;
    }
  }
  return withActiveCells(doc, cells);
}

export function replaceColor(doc: PixelDoc, x: number, y: number, color: string): PixelDoc | null {
  const target = activeLayer(doc).cells[y * doc.size + x];
  if (!target) return null;
  return withActiveCells(doc, activeLayer(doc).cells.map((c) => (c === target ? color : c)));
}

export type Transform = "flipH" | "flipV" | "rotate" | "left" | "right" | "up" | "down";

export function transformPixel(doc: PixelDoc, op: Transform): PixelDoc {
  const size = doc.size;
  const map = (x: number, y: number): Cell => {
    if (op === "flipH") return [size - 1 - x, y];
    if (op === "flipV") return [x, size - 1 - y];
    if (op === "rotate") return [size - 1 - y, x];
    if (op === "left") return [(x - 1 + size) % size, y];
    if (op === "right") return [(x + 1) % size, y];
    if (op === "up") return [x, (y - 1 + size) % size];
    return [x, (y + 1) % size];
  };
  const cells = blankCells(size);
  activeLayer(doc).cells.forEach((c, i) => {
    const [nx, ny] = map(i % size, Math.floor(i / size));
    cells[ny * size + nx] = c;
  });
  return withActiveCells(doc, cells);
}
