// Shared drawing model + canvas rendering for both modes.
// A sketch starts as a 900×1500 sheet and can grow outward without moving
// one existing coordinate; pixel art is a square grid that can gain cells
// on every side.

export const SHEET_W = 900;
export const SHEET_H = 1500;
export const SKETCH_EXPAND = 225;
export const MAX_SKETCH_W = 2700;
export const MAX_SKETCH_H = 3300;
export const PIXEL_EXPAND = 8;
export const MAX_PIXEL_SIZE = 192;
export const BOARD = 960;

export interface Pt {
  x: number;
  y: number;
}

/** `seq` is the cross-layer order strokes were laid down in, stamped by
 *  the board as each shape lands. It is what lets 撤销 take the real last
 *  stroke back even on a drawing with no saved history (drawn before
 *  v1.7, or written back by Sunny). Older shapes simply have none. */
export type Shape = (
  | { t: "pen" | "eraser"; color: string; w: number; pts: Pt[]; fill?: boolean }
  | { t: "line" | "rect" | "ellipse" | "arrow"; color: string; w: number; fill?: boolean; a: Pt; b: Pt }
  | { t: "curve"; color: string; w: number; a: Pt; c: Pt; b: Pt }
  | { t: "text"; color: string; size: number; at: Pt; text: string }
  // A grabbed region cut out of its own layer (delete, or the hole left
  // when the pixels move / change colour on the layer above). The original
  // imported picture file is never changed.
  | { t: "cut"; pts: Pt[] }
) & { seq?: number };

export type SketchBackground = { drawingId: number; opacity: number; visible: boolean };
/** One 涂画 layer. An image layer points at the original AI图/照片 drawing;
 *  strokes sit on top of it in this same layer, so the eraser can rub out
 *  what this layer shows without ever changing the original picture file. */
export type SketchLayer = {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
  shapes: Shape[];
  /** The rectangle the original picture was placed in. Keeping it in the
   *  document means growing the sheet adds paper around the picture; it
   *  never stretches or recentres what was already there. */
  image: { drawingId: number; x: number; y: number; width: number; height: number } | null;
  /** A 照片联动 layer. Linkage changes the chosen layer only: just its
   *  old content is filed in the 临时文件夹, every other layer stays.
   *  Off, it is just a picture layer, frozen to a copy before that photo
   *  is edited in place. */
  photoLink?: boolean;
  /** An AI单向联动 layer, the same idea for AI图 → 涂画: the marked
   *  bottom layer by default, or an existing layer chosen in AI图区. */
  aiLink?: boolean;
};
export type SketchDoc = {
  kind: "sketch";
  width: number;
  height: number;
  /** Top-left corner in the original coordinate system. A new sheet starts
   *  at 0,0; expanding moves this corner outward, so every stroke, word,
   *  curve point and picture keeps its exact old coordinates. */
  originX: number;
  originY: number;
  /** Compatibility copy only: every visible layer's shapes, bottom to top.
   *  `layers` is the real document — an eraser only ever cuts its own layer. */
  shapes: Shape[];
  /** Bottom layer first, top layer last (the panel shows them the other way). */
  layers: SketchLayer[];
  /** Id of the layer the pen, shapes, eraser and 清空 act on. */
  currentLayer: string;
  /** Compatibility copy of the first image layer, for older readers. */
  background: SketchBackground | null;
};
export const MAX_SKETCH_LAYERS = 12;
export type SketchImages = ReadonlyMap<number, HTMLImageElement>;
export type PixelLayer = { id: string; name: string; visible: boolean; cells: (string | null)[] };
export type PixelFrame = { id: string; layers: PixelLayer[] };
export type PixelDoc = {
  kind: "pixel";
  size: number;
  /** Current frame, visible layers composited — what Sunny and exports read first. */
  cells: (string | null)[];
  frames: PixelFrame[];
  frameIndex: number;
  layerIndex: number;
};

export function uid(): string {
  return Math.random().toString(36).slice(2, 9);
}

export function newSketchLayer(name: string, part: Partial<SketchLayer> = {}): SketchLayer {
  return { id: uid(), name, visible: true, opacity: 1, shapes: [], image: null, ...part };
}

const finiteRound = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback;

export function sketchBounds(input: { width?: unknown; height?: unknown; originX?: unknown; originY?: unknown }) {
  return {
    width: Math.min(MAX_SKETCH_W, Math.max(300, finiteRound(input.width, SHEET_W))),
    height: Math.min(MAX_SKETCH_H, Math.max(300, finiteRound(input.height, SHEET_H))),
    originX: Math.min(2000, Math.max(-2000, finiteRound(input.originX, 0))),
    originY: Math.min(2000, Math.max(-2000, finiteRound(input.originY, 0))),
  };
}

/** Add paper on all four sides. Only the bounds change: layers, strokes,
 *  picture placement and unfinished curve coordinates are untouched. */
export function expandSketch(doc: SketchDoc): SketchDoc {
  const bounds = sketchBounds(doc);
  const margin = Math.min(
    SKETCH_EXPAND,
    Math.floor((MAX_SKETCH_W - bounds.width) / 2),
    Math.floor((MAX_SKETCH_H - bounds.height) / 2),
  );
  if (margin <= 0) return doc;
  return syncSketch({
    ...doc,
    width: bounds.width + margin * 2,
    height: bounds.height + margin * 2,
    originX: bounds.originX - margin,
    originY: bounds.originY - margin,
  });
}

/** Keep the compatibility copies (`shapes`, `background`) and the current
 *  layer honest after any layer change. */
export function syncSketch(doc: SketchDoc): SketchDoc {
  const layers = doc.layers.length ? doc.layers.slice(0, MAX_SKETCH_LAYERS) : [newSketchLayer("图层 1")];
  const current = layers.find((l) => l.id === doc.currentLayer) ?? layers[layers.length - 1] ?? layers[0];
  const imageLayer = layers.find((l) => l.image);
  return {
    kind: "sketch",
    ...sketchBounds(doc),
    layers,
    currentLayer: current?.id ?? "",
    shapes: layers.filter((l) => l.visible).flatMap((l) => l.shapes),
    background: imageLayer?.image
      ? { drawingId: imageLayer.image.drawingId, opacity: imageLayer.opacity, visible: imageLayer.visible }
      : null,
  };
}

export function emptySketch(): SketchDoc {
  const layer = newSketchLayer("图层 1");
  return syncSketch({
    kind: "sketch", width: SHEET_W, height: SHEET_H, originX: 0, originY: 0,
    shapes: [], layers: [layer], currentLayer: layer.id, background: null,
  });
}

export function currentSketchLayer(doc: SketchDoc): SketchLayer {
  return doc.layers.find((l) => l.id === doc.currentLayer)
    ?? doc.layers[doc.layers.length - 1]
    ?? newSketchLayer("图层 1");
}

export function sketchLayerEmpty(layer: SketchLayer): boolean {
  return !layer.image && layer.shapes.length === 0;
}

export function sketchIsEmpty(doc: SketchDoc): boolean {
  return doc.layers.every(sketchLayerEmpty);
}

/** Accept layered documents, Sunny write-backs and old flat sketches alike.
 *  An old sketch keeps everything: its tracing background becomes the bottom
 *  底图 layer and its strokes become 图层 1 above it, selected, so opening an
 *  old drawing never silently starts editing the picture underneath. */
export function normalizeSketchDoc(input: {
  width?: unknown;
  height?: unknown;
  originX?: unknown;
  originY?: unknown;
  shapes?: unknown;
  layers?: unknown;
  currentLayer?: unknown;
  background?: unknown;
}): SketchDoc {
  const shapesOf = (v: unknown): Shape[] =>
    Array.isArray(v)
      ? v.filter((s): s is Shape => Boolean(s) && typeof s === "object" && typeof (s as { t?: unknown }).t === "string")
      : [];
  const opacityOf = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0.1, v)) : 1;
  const drawingIdOf = (v: unknown) =>
    typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
  const bounds = sketchBounds(input);
  const imageOf = (drawingId: number, raw: Record<string, unknown> = {}) => ({
    drawingId,
    x: finiteRound(raw.x, bounds.originX),
    y: finiteRound(raw.y, bounds.originY),
    width: Math.min(MAX_SKETCH_W, Math.max(1, finiteRound(raw.width, bounds.width))),
    height: Math.min(MAX_SKETCH_H, Math.max(1, finiteRound(raw.height, bounds.height))),
  });

  if (Array.isArray(input.layers) && input.layers.length) {
    const seen = new Set<string>();
    const layers = input.layers.slice(0, MAX_SKETCH_LAYERS).map((raw, i) => {
      const l = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      let id = typeof l.id === "string" && l.id.trim() ? l.id : uid();
      while (seen.has(id)) id = uid();
      seen.add(id);
      const image = (l.image && typeof l.image === "object" ? l.image : {}) as Record<string, unknown>;
      const drawingId = drawingIdOf(image.drawingId);
      return {
        id,
        name: typeof l.name === "string" && l.name.trim() ? l.name.trim().slice(0, 24) : `图层 ${i + 1}`,
        visible: l.visible !== false,
        opacity: opacityOf(l.opacity),
        shapes: shapesOf(l.shapes),
        image: drawingId ? imageOf(drawingId, image) : null,
        ...(l.photoLink === true && drawingId ? { photoLink: true } : {}),
        ...(l.aiLink === true && drawingId && l.photoLink !== true ? { aiLink: true } : {}),
      };
    });
    const wanted = typeof input.currentLayer === "string"
      ? layers.find((l) => l.id === input.currentLayer)
      : typeof input.currentLayer === "number"
        ? layers[Math.min(layers.length - 1, Math.max(0, Math.trunc(input.currentLayer)))]
        : undefined;
    return syncSketch({
      kind: "sketch", ...bounds, shapes: [], layers,
      currentLayer: (wanted ?? layers[layers.length - 1])?.id ?? "", background: null,
    });
  }

  const bg = (input.background && typeof input.background === "object" ? input.background : {}) as Record<string, unknown>;
  const bgId = drawingIdOf(bg.drawingId);
  const drawing = newSketchLayer("图层 1", { shapes: shapesOf(input.shapes) });
  const layers = bgId
    ? [
        newSketchLayer("底图", {
          visible: bg.visible !== false,
          opacity: opacityOf(bg.opacity),
          image: imageOf(bgId),
        }),
        drawing,
      ]
    : [drawing];
  return syncSketch({
    kind: "sketch", ...bounds, shapes: [], layers,
    currentLayer: drawing.id, background: null,
  });
}

export function blankCells(size: number): (string | null)[] {
  return Array<string | null>(size * size).fill(null);
}

export function compositeLayers(layers: PixelLayer[], size: number): (string | null)[] {
  const out = blankCells(size);
  layers.forEach((layer) => {
    if (!layer.visible) return;
    layer.cells.forEach((c, i) => {
      if (c) out[i] = c;
    });
  });
  return out;
}

export function syncPixel(doc: PixelDoc): PixelDoc {
  const frameIndex = Math.min(Math.max(0, doc.frameIndex), doc.frames.length - 1);
  const frame = doc.frames[frameIndex] ?? doc.frames[0];
  const layerIndex = frame ? Math.min(Math.max(0, doc.layerIndex), frame.layers.length - 1) : 0;
  return {
    ...doc,
    frameIndex,
    layerIndex,
    cells: frame ? compositeLayers(frame.layers, doc.size) : blankCells(doc.size),
  };
}

export function clonePixel(doc: PixelDoc): PixelDoc {
  return JSON.parse(JSON.stringify(doc)) as PixelDoc;
}

/** Accept old flat pixel documents and Sunny write-backs alike. */
export function normalizePixelDoc(input: {
  size: number;
  cells: (string | null)[];
  frames?: PixelFrame[];
  frameIndex?: number;
  layerIndex?: number;
}): PixelDoc {
  const size = Number.isInteger(input.size)
    ? Math.min(MAX_PIXEL_SIZE, Math.max(16, input.size))
    : 32;
  const fix = (cells: (string | null)[] | undefined) =>
    Array.from({ length: size * size }, (_, i) => cells?.[i] ?? null);
  let frames: PixelFrame[] = [];
  if (Array.isArray(input.frames)) {
    frames = input.frames.slice(0, 24).map((f) => ({
      id: f.id || uid(),
      layers: (Array.isArray(f.layers) && f.layers.length ? f.layers : [{ id: uid(), name: "图层 1", visible: true, cells: blankCells(size) }])
        .slice(0, 8)
        .map((l, li) => ({ id: l.id || uid(), name: l.name || `图层 ${li + 1}`, visible: l.visible !== false, cells: fix(l.cells) })),
    }));
  }
  if (!frames.length) {
    frames = [{ id: uid(), layers: [{ id: uid(), name: "图层 1", visible: true, cells: fix(input.cells) }] }];
  } else {
    // A write-back that only changed the flat cells still has to show.
    const idx = Math.min(Math.max(0, input.frameIndex ?? 0), frames.length - 1);
    const frame = frames[idx];
    const cells = fix(input.cells);
    if (frame && cells.some((c, i) => c !== compositeLayers(frame.layers, size)[i])) {
      frame.layers = [{ id: uid(), name: "图层 1", visible: true, cells }];
    }
  }
  return syncPixel({
    kind: "pixel",
    size,
    cells: fix(input.cells),
    frames,
    frameIndex: input.frameIndex ?? 0,
    layerIndex: input.layerIndex ?? 0,
  });
}

export function activeFrame(doc: PixelDoc): PixelFrame {
  return doc.frames[doc.frameIndex] ?? doc.frames[0] ?? { id: uid(), layers: [{ id: uid(), name: "图层 1", visible: true, cells: blankCells(doc.size) }] };
}

export function activeLayer(doc: PixelDoc): PixelLayer {
  const frame = activeFrame(doc);
  return frame.layers[doc.layerIndex] ?? frame.layers[0] ?? { id: uid(), name: "图层 1", visible: true, cells: blankCells(doc.size) };
}

export function withActiveCells(doc: PixelDoc, cells: (string | null)[]): PixelDoc {
  const next = clonePixel(doc);
  const layer = activeLayer(next);
  layer.cells = cells;
  layer.visible = true;
  return syncPixel(next);
}

export function pixelFrameCells(doc: PixelDoc, index: number): (string | null)[] {
  const frame = doc.frames[index];
  return frame ? compositeLayers(frame.layers, doc.size) : blankCells(doc.size);
}

export const FONT = '"PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif';

function strokePath(ctx: CanvasRenderingContext2D, pts: Pt[]) {
  const first = pts[0];
  if (!first) return;
  ctx.beginPath();
  if (pts.length === 1) {
    ctx.moveTo(first.x, first.y);
    ctx.lineTo(first.x + 0.1, first.y + 0.1);
    ctx.stroke();
    return;
  }
  ctx.moveTo(first.x, first.y);
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const next = pts[i + 1];
    if (!p || !next) continue;
    ctx.quadraticCurveTo(p.x, p.y, (p.x + next.x) / 2, (p.y + next.y) / 2);
  }
  const last = pts[pts.length - 1];
  if (last) ctx.lineTo(last.x, last.y);
  ctx.stroke();
}

export function drawShape(ctx: CanvasRenderingContext2D, s: Shape) {
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (s.t === "cut") {
    if (s.pts.length >= 3) {
      ctx.globalCompositeOperation = "destination-out";
      ctx.beginPath();
      s.pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    return;
  }
  if (s.t === "text") {
    ctx.fillStyle = s.color;
    ctx.font = `600 ${s.size}px ${FONT}`;
    ctx.textBaseline = "top";
    s.text.split("\n").forEach((line, i) => ctx.fillText(line, s.at.x, s.at.y + i * s.size * 1.25));
    ctx.restore();
    return;
  }
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineWidth = s.w;
  if (s.t === "pen" || s.t === "eraser") {
    if (s.t === "eraser") ctx.globalCompositeOperation = "destination-out";
    // A filled pen shape is a closed outline Sunny sent compactly
    // (saveSketchCompact path with fill): paint the inside, then the edge.
    if (s.t === "pen" && s.fill && s.pts.length >= 3) {
      ctx.beginPath();
      s.pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();
      ctx.fill();
    }
    strokePath(ctx, s.pts);
  } else if (s.t === "curve") {
    ctx.beginPath();
    ctx.moveTo(s.a.x, s.a.y);
    ctx.quadraticCurveTo(s.c.x, s.c.y, s.b.x, s.b.y);
    ctx.stroke();
  } else if (s.t === "line" || s.t === "arrow") {
    ctx.beginPath();
    ctx.moveTo(s.a.x, s.a.y);
    ctx.lineTo(s.b.x, s.b.y);
    ctx.stroke();
    if (s.t === "arrow") {
      const angle = Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x);
      const head = Math.max(28, s.w * 4.5);
      ctx.beginPath();
      ctx.moveTo(s.b.x, s.b.y);
      ctx.lineTo(s.b.x - head * Math.cos(angle - 0.45), s.b.y - head * Math.sin(angle - 0.45));
      ctx.lineTo(s.b.x - head * Math.cos(angle + 0.45), s.b.y - head * Math.sin(angle + 0.45));
      ctx.closePath();
      ctx.fill();
    }
  } else if (s.t === "rect") {
    const x = Math.min(s.a.x, s.b.x);
    const y = Math.min(s.a.y, s.b.y);
    const w = Math.abs(s.b.x - s.a.x);
    const h = Math.abs(s.b.y - s.a.y);
    if (s.fill) ctx.fillRect(x, y, w, h);
    else ctx.strokeRect(x, y, w, h);
  } else if (s.t === "ellipse") {
    ctx.beginPath();
    ctx.ellipse(
      (s.a.x + s.b.x) / 2,
      (s.a.y + s.b.y) / 2,
      Math.abs(s.b.x - s.a.x) / 2,
      Math.abs(s.b.y - s.a.y) / 2,
      0,
      0,
      Math.PI * 2,
    );
    if (s.fill) ctx.fill();
    else ctx.stroke();
  }
  ctx.restore();
}

/** One layer on its own transparent canvas: the original picture first (if
 *  this is a 底图 layer), then this layer's strokes in order. The eraser's
 *  destination-out therefore only ever rubs out this layer — never the
 *  paper, never another layer, and never the original picture file. */
export function sketchLayerCanvas(
  layer: SketchLayer,
  doc: SketchDoc,
  images: SketchImages = new Map(),
  scale = 1,
  draft?: Shape | null,
): HTMLCanvasElement {
  const bounds = sketchBounds(doc);
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(bounds.width * scale));
  c.height = Math.max(1, Math.round(bounds.height * scale));
  const ctx = c.getContext("2d");
  if (ctx) {
    ctx.scale(scale, scale);
    ctx.translate(-bounds.originX, -bounds.originY);
    const img = layer.image ? images.get(layer.image.drawingId) : undefined;
    if (img && layer.image) {
      drawContained(ctx, img, layer.image.x, layer.image.y, layer.image.width, layer.image.height, 1);
    }
    layer.shapes.forEach((s) => drawShape(ctx, s));
    if (draft) drawShape(ctx, draft);
  }
  return c;
}

function paintSketchLayers(ctx: CanvasRenderingContext2D, doc: SketchDoc, images: SketchImages, draft?: Shape | null) {
  doc.layers.forEach((layer) => {
    const isCurrent = layer.id === doc.currentLayer;
    if (!layer.visible && !(draft && isCurrent)) return;
    ctx.save();
    ctx.globalAlpha = layer.opacity;
    ctx.drawImage(sketchLayerCanvas(layer, doc, images, 1, isCurrent ? draft : null), doc.originX, doc.originY);
    ctx.restore();
  });
}

export function drawContained(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  opacity: number,
) {
  const scale = Math.min(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * scale;
  const dh = img.naturalHeight * scale;
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  ctx.restore();
}

export function paintSketch(
  canvas: HTMLCanvasElement,
  doc: SketchDoc,
  markers: Pt[],
  images: SketchImages = new Map(),
  draft?: Shape | null,
  // This screen's own pan/zoom, never part of the document: the same
  // sheet on a big monitor and a small phone is the same sheet, the phone
  // just looks at part of it and drags the rest back into sight.
  view: PixelView = { scale: 1, x: 0, y: 0 },
  // This screen's grab outline (and, while moving, the grabbed pixels
  // themselves). Never part of the document or an export.
  selection?: { pts: Pt[]; image?: HTMLCanvasElement; x?: number; y?: number; opacity?: number } | null,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const bounds = sketchBounds(doc);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, bounds.width, bounds.height);
  ctx.fillStyle = "#dfe6ef";
  ctx.fillRect(0, 0, bounds.width, bounds.height);
  // The view is still this screen's temporary scale/x/y over the canvas;
  // translating by the document origin keeps old coordinates where they were.
  ctx.setTransform(
    view.scale,
    0,
    0,
    view.scale,
    view.x - bounds.originX * view.scale,
    view.y - bounds.originY * view.scale,
  );
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(bounds.originX, bounds.originY, bounds.width, bounds.height);
  // Drafting-paper grid: fine squares, stronger every five. It stays locked
  // to the original coordinates when new paper appears around them.
  for (let x = Math.ceil(bounds.originX / 45) * 45; x <= bounds.originX + bounds.width; x += 45) {
    ctx.strokeStyle = x % 225 === 0 ? "#c9d6e8" : "#e6edf6";
    ctx.lineWidth = x % 225 === 0 ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(x, bounds.originY);
    ctx.lineTo(x, bounds.originY + bounds.height);
    ctx.stroke();
  }
  for (let y = Math.ceil(bounds.originY / 45) * 45; y <= bounds.originY + bounds.height; y += 45) {
    ctx.strokeStyle = y % 225 === 0 ? "#c9d6e8" : "#e6edf6";
    ctx.lineWidth = y % 225 === 0 ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(bounds.originX, y);
    ctx.lineTo(bounds.originX + bounds.width, y);
    ctx.stroke();
  }
  paintSketchLayers(ctx, doc, images, draft);
  if (selection?.image) {
    ctx.save();
    ctx.globalAlpha = selection.opacity ?? 1;
    ctx.drawImage(selection.image, selection.x ?? bounds.originX, selection.y ?? bounds.originY);
    ctx.restore();
  }
  if (selection && selection.pts.length >= 2) {
    const outline = () => {
      ctx.beginPath();
      selection.pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      if (selection.pts.length >= 3) ctx.closePath();
    };
    ctx.save();
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 7 / view.scale;
    ctx.setLineDash([]);
    outline();
    ctx.stroke();
    ctx.strokeStyle = "#e4572e";
    ctx.lineWidth = 3.5 / view.scale;
    ctx.setLineDash([14 / view.scale, 10 / view.scale]);
    outline();
    ctx.stroke();
    ctx.restore();
  }
  markers.forEach((p) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 14, 0, Math.PI * 2);
    ctx.fillStyle = "#e4572e";
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
  });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

export function sketchExportCanvas(
  doc: SketchDoc,
  options: { white?: boolean; images?: SketchImages } = {},
): HTMLCanvasElement {
  const bounds = sketchBounds(doc);
  const c = document.createElement("canvas");
  c.width = bounds.width;
  c.height = bounds.height;
  const ctx = c.getContext("2d");
  if (ctx) {
    if (options.white !== false) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, bounds.width, bounds.height);
    }
    ctx.translate(-bounds.originX, -bounds.originY);
    paintSketchLayers(ctx, doc, options.images ?? new Map());
  }
  return c;
}

export interface PixelView {
  scale: number;
  x: number;
  y: number;
}

export function paintPixel(canvas: HTMLCanvasElement, doc: PixelDoc, view: PixelView, onion = false) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, BOARD, BOARD);
  ctx.fillStyle = "#dfe6ef";
  ctx.fillRect(0, 0, BOARD, BOARD);
  ctx.setTransform(view.scale, 0, 0, view.scale, view.x, view.y);
  const cell = BOARD / doc.size;
  // Checkerboard = transparent
  for (let y = 0; y < doc.size; y++) {
    for (let x = 0; x < doc.size; x++) {
      ctx.fillStyle = (x + y) % 2 === 0 ? "#ffffff" : "#edf1f7";
      ctx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
  const paintCells = (cells: (string | null)[], alpha: number) => {
    ctx.save();
    ctx.globalAlpha = alpha;
    cells.forEach((color, i) => {
      if (!color) return;
      ctx.fillStyle = color;
      ctx.fillRect((i % doc.size) * cell, Math.floor(i / doc.size) * cell, cell, cell);
    });
    ctx.restore();
  };
  if (onion) {
    if (doc.frameIndex > 0) paintCells(pixelFrameCells(doc, doc.frameIndex - 1), 0.35);
    if (doc.frameIndex < doc.frames.length - 1) paintCells(pixelFrameCells(doc, doc.frameIndex + 1), 0.18);
  }
  paintCells(doc.cells, 1);
  ctx.strokeStyle = "rgba(27,37,55,0.16)";
  ctx.lineWidth = 1 / view.scale;
  ctx.beginPath();
  for (let i = 0; i <= doc.size; i++) {
    ctx.moveTo(i * cell, 0);
    ctx.lineTo(i * cell, BOARD);
    ctx.moveTo(0, i * cell);
    ctx.lineTo(BOARD, i * cell);
  }
  ctx.stroke();
  // Centre lines help when drawing a character.
  ctx.strokeStyle = "rgba(228,87,46,0.45)";
  ctx.lineWidth = 2 / view.scale;
  ctx.beginPath();
  ctx.moveTo(BOARD / 2, 0);
  ctx.lineTo(BOARD / 2, BOARD);
  ctx.moveTo(0, BOARD / 2);
  ctx.lineTo(BOARD, BOARD / 2);
  ctx.stroke();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

export function pixelCellsCanvas(
  cells: (string | null)[],
  size: number,
  scale: number,
  white = false,
): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = size * scale;
  c.height = size * scale;
  const ctx = c.getContext("2d");
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    if (white) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, c.width, c.height);
    }
    cells.forEach((color, i) => {
      if (!color) return;
      ctx.fillStyle = color;
      ctx.fillRect((i % size) * scale, Math.floor(i / size) * scale, scale, scale);
    });
  }
  return c;
}

/** Nearest-neighbour export: each pixel becomes an exact block, edges stay sharp. */
export function pixelExportCanvas(doc: PixelDoc, scale?: number, white = false): HTMLCanvasElement {
  return pixelCellsCanvas(doc.cells, doc.size, scale ?? Math.max(1, Math.round(1024 / doc.size)), white);
}

export function floodRegion(cells: (string | null)[], size: number, startX: number, startY: number): number[] {
  const target = cells[startY * size + startX] ?? null;
  const seen = new Set<number>();
  const stack: [number, number][] = [[startX, startY]];
  while (stack.length) {
    const item = stack.pop();
    if (!item) break;
    const [x, y] = item;
    if (x < 0 || y < 0 || x >= size || y >= size) continue;
    const i = y * size + x;
    if (seen.has(i) || (cells[i] ?? null) !== target) continue;
    seen.add(i);
    stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }
  return [...seen];
}

export function floodFill(doc: PixelDoc, startX: number, startY: number, color: string): (string | null)[] {
  const cells = [...activeLayer(doc).cells];
  const target = cells[startY * doc.size + startX] ?? null;
  if (target === color) return cells;
  const stack: [number, number][] = [[startX, startY]];
  while (stack.length) {
    const item = stack.pop();
    if (!item) break;
    const [x, y] = item;
    if (x < 0 || y < 0 || x >= doc.size || y >= doc.size) continue;
    if ((cells[y * doc.size + x] ?? null) !== target) continue;
    cells[y * doc.size + x] = color;
    stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }
  return cells;
}

export function emptyPixel(size: number): PixelDoc {
  return {
    kind: "pixel",
    size,
    cells: blankCells(size),
    frames: [{ id: uid(), layers: [{ id: uid(), name: "图层 1", visible: true, cells: blankCells(size) }] }],
    frameIndex: 0,
    layerIndex: 0,
  };
}

/** Change grid size, keeping the overlapping top-left pixels in every frame and layer. */
export function resizePixel(doc: PixelDoc, size: number): PixelDoc {
  // Presets are centred too: growing adds room around the picture, and
  // shrinking keeps the middle (the cropped edge is still in undo).
  const offset = Math.floor((size - doc.size) / 2);
  const resizeCells = (cells: (string | null)[]) => {
    const next = blankCells(size);
    for (let y = 0; y < doc.size; y++) {
      for (let x = 0; x < doc.size; x++) {
        const nx = x + offset;
        const ny = y + offset;
        if (nx >= 0 && nx < size && ny >= 0 && ny < size) next[ny * size + nx] = cells[y * doc.size + x] ?? null;
      }
    }
    return next;
  };
  return syncPixel({
    ...clonePixel(doc),
    size,
    cells: resizeCells(doc.cells),
    frames: doc.frames.map((f) => ({
      ...f,
      layers: f.layers.map((l) => ({ ...l, cells: resizeCells(l.cells) })),
    })),
  });
}

/** Add cells on all four sides of every frame and layer. The old picture
 *  stays together in the middle, cell for cell; only blank cells are new. */
export function expandPixel(doc: PixelDoc): PixelDoc {
  const margin = Math.min(PIXEL_EXPAND, Math.floor((MAX_PIXEL_SIZE - doc.size) / 2));
  if (margin <= 0) return doc;
  const size = doc.size + margin * 2;
  const grow = (cells: (string | null)[]) => {
    const next = blankCells(size);
    for (let y = 0; y < doc.size; y++) {
      for (let x = 0; x < doc.size; x++) {
        next[(y + margin) * size + x + margin] = cells[y * doc.size + x] ?? null;
      }
    }
    return next;
  };
  return syncPixel({
    ...clonePixel(doc),
    size,
    cells: grow(doc.cells),
    frames: doc.frames.map((f) => ({
      ...f,
      layers: f.layers.map((l) => ({ ...l, cells: grow(l.cells) })),
    })),
  });
}

export function canvasToPngBase64(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL("image/png").split(",")[1] ?? "";
}
