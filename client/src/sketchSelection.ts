import { sketchLayerCanvas, type Pt, type SketchDoc, type SketchImages, type SketchLayer } from "./drawing";

/** A Photoshop-style grab on one 涂画 layer. The outline itself is only
 *  this screen's editing state; grabbing, moving, deleting or recolouring
 *  is the content commit that autosaves, syncs and can be undone. */
export type SketchSelection = { layerId: string; pts: Pt[] };
export type RegionBounds = { x: number; y: number; width: number; height: number };

export function rectRegion(a: Pt, b: Pt): Pt[] {
  const x1 = Math.min(a.x, b.x);
  const y1 = Math.min(a.y, b.y);
  const x2 = Math.max(a.x, b.x);
  const y2 = Math.max(a.y, b.y);
  return [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }];
}

export function regionBounds(pts: Pt[], doc?: SketchDoc): RegionBounds {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  let x1 = Math.floor(Math.min(...xs));
  let y1 = Math.floor(Math.min(...ys));
  let x2 = Math.ceil(Math.max(...xs));
  let y2 = Math.ceil(Math.max(...ys));
  if (doc) {
    x1 = Math.max(doc.originX, x1);
    y1 = Math.max(doc.originY, y1);
    x2 = Math.min(doc.originX + doc.width, x2);
    y2 = Math.min(doc.originY + doc.height, y2);
  }
  return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) };
}

export function pointInRegion(p: Pt, pts: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (!a || !b) continue;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** The real pixels of one layer inside the outline: its imported picture
 *  and strokes exactly as rendered, transparent outside a lasso. Other
 *  layers are never flattened into the grab. */
export function grabLayerRegion(
  doc: SketchDoc,
  layer: SketchLayer,
  pts: Pt[],
  images: SketchImages,
): { canvas: HTMLCanvasElement; bounds: RegionBounds } | null {
  const bounds = regionBounds(pts, doc);
  if (bounds.width < 2 || bounds.height < 2) return null;
  const canvas = document.createElement("canvas");
  canvas.width = bounds.width;
  canvas.height = bounds.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.beginPath();
  pts.forEach((p, i) => {
    if (i === 0) ctx.moveTo(p.x - bounds.x, p.y - bounds.y);
    else ctx.lineTo(p.x - bounds.x, p.y - bounds.y);
  });
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(sketchLayerCanvas(layer, doc, images), doc.originX - bounds.x, doc.originY - bounds.y);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let hasPixels = false;
  for (let i = 3; i < data.length; i += 4) {
    if ((data[i] ?? 0) > 0) { hasPixels = true; break; }
  }
  return hasPixels ? { canvas, bounds } : null;
}

/** Recolour only the grabbed pixels, keeping their alpha and some of their
 *  light and shade so black strokes become a deep version of the chosen
 *  colour instead of staying black. */
export function recolourRegion(source: HTMLCanvasElement, hex: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return canvas;
  ctx.drawImage(source, 0, 0);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const target = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) || 0);
  for (let i = 0; i < image.data.length; i += 4) {
    if ((image.data[i + 3] ?? 0) === 0) continue;
    const light = ((image.data[i] ?? 0) * 0.299 + (image.data[i + 1] ?? 0) * 0.587 + (image.data[i + 2] ?? 0) * 0.114) / 255;
    const factor = 0.48 + light * 0.72;
    image.data[i] = Math.min(255, Math.round((target[0] ?? 0) * factor));
    image.data[i + 1] = Math.min(255, Math.round((target[1] ?? 0) * factor));
    image.data[i + 2] = Math.min(255, Math.round((target[2] ?? 0) * factor));
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}
