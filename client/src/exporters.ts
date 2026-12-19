// File exporters written in plain code: raster formats through the canvas
// where the browser can encode them, plus hand-written GIF, BMP, SVG, PDF
// and PPTX so a phone can always save the format that was picked.
import {
pixelCellsCanvas,
pixelExportCanvas,
pixelFrameCells,
sketchExportCanvas,
type PixelDoc,
type Shape,
type SketchDoc,
type SketchImages,
} from "./drawing";

export type ExportFormat = "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "svg" | "pdf" | "pptx";
export type ExportSource = {
  mode: "sketch" | "pixel";
  title: string;
  sketch: SketchDoc;
  sketchImages: SketchImages;
  pixel: PixelDoc;
  white: boolean;
  pixelSize: "original" | "large";
};
export type Exported = { blob: Blob; ext: string; fallback?: string };

function raster(source: ExportSource, white = source.white): HTMLCanvasElement {
  if (source.mode === "sketch") return sketchExportCanvas(source.sketch, { white, images: source.sketchImages });
  const scale = source.pixelSize === "original" ? 1 : Math.max(1, Math.round(1024 / source.pixel.size));
  return pixelExportCanvas(source.pixel, scale, white);
}

function largeRaster(source: ExportSource): HTMLCanvasElement {
  return source.mode === "sketch"
    ? sketchExportCanvas(source.sketch, { white: true, images: source.sketchImages })
    : pixelExportCanvas(source.pixel, Math.max(1, Math.round(1024 / source.pixel.size)), true);
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((res) => canvas.toBlob(res, type, quality));
}

async function pngExport(canvas: HTMLCanvasElement, fallback?: string): Promise<Exported> {
  const blob = await canvasBlob(canvas, "image/png");
  if (!blob) throw new Error("图片没做出来，请再试一次。");
  return { blob, ext: "png", fallback };
}

function scaled(canvas: HTMLCanvasElement, maxW: number): HTMLCanvasElement {
  if (canvas.width <= maxW) return canvas;
  const c = document.createElement("canvas");
  c.width = maxW;
  c.height = Math.round((canvas.height * maxW) / canvas.width);
  c.getContext("2d")?.drawImage(canvas, 0, 0, c.width, c.height);
  return c;
}

function imageData(canvas: HTMLCanvasElement): ImageData {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("图片没做出来，请再试一次。");
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

// ---- BMP (32-bit) ----
function bmpBlob(canvas: HTMLCanvasElement): Blob {
  const { width: w, height: h, data } = imageData(canvas);
  const bytes = new Uint8Array(54 + w * h * 4);
  const view = new DataView(bytes.buffer);
  bytes.set([0x42, 0x4d]);
  view.setUint32(2, bytes.length, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, w, true);
  view.setInt32(22, h, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 32, true);
  view.setUint32(34, w * h * 4, true);
  let o = 54;
  for (let y = h - 1; y >= 0; y--) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      bytes[o++] = data[i + 2] ?? 0;
      bytes[o++] = data[i + 1] ?? 0;
      bytes[o++] = data[i] ?? 0;
      bytes[o++] = data[i + 3] ?? 255;
    }
  }
  return new Blob([bytes.buffer as ArrayBuffer], { type: "image/bmp" });
}

// ---- GIF89a with LZW, one local palette per frame ----
function gifFrame(img: ImageData) {
  const { width: w, height: h, data } = img;
  let transparent = false;
  const exact = new Set<number>();
  for (let i = 0; i < data.length; i += 4) {
    if ((data[i + 3] ?? 255) < 128) transparent = true;
    else exact.add(((data[i] ?? 0) << 16) | ((data[i + 1] ?? 0) << 8) | (data[i + 2] ?? 0));
  }
  const quantize = exact.size > 255;
  const keyOf = (i: number) => {
    let r = data[i] ?? 0;
    let g = data[i + 1] ?? 0;
    let b = data[i + 2] ?? 0;
    if (quantize) {
      const q = (v: number) => Math.round(v / 51) * 51;
      r = q(r); g = q(g); b = q(b);
    }
    return (r << 16) | (g << 8) | b;
  };
  const palette: number[] = transparent ? [0] : [];
  const indexOf = new Map<number, number>();
  const indices = new Uint8Array(w * h);
  for (let p = 0, i = 0; p < w * h; p++, i += 4) {
    if (transparent && (data[i + 3] ?? 255) < 128) {
      indices[p] = 0;
      continue;
    }
    const key = keyOf(i);
    let idx = indexOf.get(key);
    if (idx === undefined) {
      idx = Math.min(255, palette.length);
      if (palette.length < 256) palette.push(key);
      indexOf.set(key, idx);
    }
    indices[p] = idx;
  }
  let bits = 2;
  while (1 << bits < palette.length) bits++;
  return { w, h, palette, indices, transparent, bits };
}

function lzw(indices: Uint8Array, minCode: number): number[] {
  const clear = 1 << minCode;
  const eoi = clear + 1;
  const out: number[] = [];
  let bitBuffer = 0;
  let bitCount = 0;
  let codeSize = minCode + 1;
  const emit = (code: number) => {
    bitBuffer |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      out.push(bitBuffer & 255);
      bitBuffer >>= 8;
      bitCount -= 8;
    }
  };
  let dict = new Map<string, number>();
  let next = eoi + 1;
  const reset = () => {
    dict = new Map();
    next = eoi + 1;
    codeSize = minCode + 1;
  };
  emit(clear);
  let prefix = indices[0] ?? 0;
  let prefixKey = String(prefix);
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i] ?? 0;
    const key = `${prefixKey},${k}`;
    const found = dict.get(key);
    if (found !== undefined) {
      prefix = found;
      prefixKey = key;
      continue;
    }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next++);
      if (next - 1 >= 1 << codeSize && codeSize < 12) codeSize++;
    } else {
      emit(clear);
      reset();
    }
    prefix = k;
    prefixKey = String(k);
  }
  emit(prefix);
  emit(eoi);
  if (bitCount > 0) out.push(bitBuffer & 255);
  return out;
}

export function gifBlob(canvases: HTMLCanvasElement[], delayCs = 18): Blob {
  const frames = canvases.map((c) => gifFrame(imageData(c)));
  const first = frames[0];
  if (!first) throw new Error("没有可导出的画面。");
  const bytes: number[] = [];
  const push = (...v: number[]) => bytes.push(...v);
  const text = (t: string) => [...t].forEach((ch) => bytes.push(ch.charCodeAt(0)));
  const u16 = (v: number) => push(v & 255, (v >> 8) & 255);
  text("GIF89a");
  u16(first.w); u16(first.h);
  push(0x70, 0, 0);
  if (frames.length > 1) {
    push(0x21, 0xff, 11);
    text("NETSCAPE2.0");
    push(3, 1, 0, 0, 0);
  }
  frames.forEach((f) => {
    push(0x21, 0xf9, 4, f.transparent ? 0x09 : 0x08);
    u16(frames.length > 1 ? delayCs : 0);
    push(0, 0);
    push(0x2c);
    u16(0); u16(0); u16(f.w); u16(f.h);
    push(0x80 | (f.bits - 1));
    for (let i = 0; i < 1 << f.bits; i++) {
      const c = f.palette[i] ?? 0;
      push((c >> 16) & 255, (c >> 8) & 255, c & 255);
    }
    const minCode = Math.max(2, f.bits);
    push(minCode);
    const data = lzw(f.indices, minCode);
    for (let i = 0; i < data.length; i += 255) {
      const chunk = data.slice(i, i + 255);
      push(chunk.length, ...chunk);
    }
    push(0);
  });
  push(0x3b);
  return new Blob([new Uint8Array(bytes).buffer as ArrayBuffer], { type: "image/gif" });
}

// ---- SVG ----
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const num = (v: number) => Math.round(v * 10) / 10;

function pathOf(pts: { x: number; y: number }[]): string {
  const first = pts[0];
  if (!first) return "";
  if (pts.length === 1) return `M ${num(first.x)} ${num(first.y)} l 0.1 0.1`;
  let d = `M ${num(first.x)} ${num(first.y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const n = pts[i + 1];
    if (p && n) d += ` Q ${num(p.x)} ${num(p.y)} ${num((p.x + n.x) / 2)} ${num((p.y + n.y) / 2)}`;
  }
  const last = pts[pts.length - 1];
  if (last) d += ` L ${num(last.x)} ${num(last.y)}`;
  return d;
}

function shapeSvg(s: Shape): string {
  if (s.t === "cut") return "";
  if (s.t === "text") {
    const lines = s.text.split("\n").map((line, i) =>
      `<tspan x="${num(s.at.x)}" dy="${i === 0 ? s.size : s.size * 1.25}">${esc(line)}</tspan>`).join("");
    return `<text x="${num(s.at.x)}" y="${num(s.at.y)}" fill="${s.color}" font-size="${s.size}" font-weight="600" font-family="PingFang SC, Microsoft YaHei, sans-serif">${lines}</text>`;
  }
  const common = `stroke="${s.color}" stroke-width="${s.w}" stroke-linecap="round" stroke-linejoin="round"`;
  if (s.t === "pen" || s.t === "eraser") return `<path d="${pathOf(s.pts)}" fill="none" ${common}/>`;
  if (s.t === "curve") return `<path d="M ${num(s.a.x)} ${num(s.a.y)} Q ${num(s.c.x)} ${num(s.c.y)} ${num(s.b.x)} ${num(s.b.y)}" fill="none" ${common}/>`;
  if (s.t === "line") return `<line x1="${num(s.a.x)}" y1="${num(s.a.y)}" x2="${num(s.b.x)}" y2="${num(s.b.y)}" ${common}/>`;
  if (s.t === "arrow") {
    const angle = Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x);
    const head = Math.max(28, s.w * 4.5);
    const p = (a: number) => `${num(s.b.x - head * Math.cos(a))},${num(s.b.y - head * Math.sin(a))}`;
    return `<line x1="${num(s.a.x)}" y1="${num(s.a.y)}" x2="${num(s.b.x)}" y2="${num(s.b.y)}" ${common}/><polygon points="${num(s.b.x)},${num(s.b.y)} ${p(angle - 0.45)} ${p(angle + 0.45)}" fill="${s.color}"/>`;
  }
  if (s.t === "rect") {
    const x = Math.min(s.a.x, s.b.x);
    const y = Math.min(s.a.y, s.b.y);
    return `<rect x="${num(x)}" y="${num(y)}" width="${num(Math.abs(s.b.x - s.a.x))}" height="${num(Math.abs(s.b.y - s.a.y))}" fill="${s.fill ? s.color : "none"}" ${common}/>`;
  }
  if (s.t !== "ellipse") return "";
  return `<ellipse cx="${num((s.a.x + s.b.x) / 2)}" cy="${num((s.a.y + s.b.y) / 2)}" rx="${num(Math.abs(s.b.x - s.a.x) / 2)}" ry="${num(Math.abs(s.b.y - s.a.y) / 2)}" fill="${s.fill ? s.color : "none"}" ${common}/>`;
}

function svgText(source: ExportSource): string {
  if (source.mode === "pixel") {
    const { size, cells } = source.pixel;
    const rects = cells.map((c, i) => c ? `<rect x="${i % size}" y="${Math.floor(i / size)}" width="1" height="1" fill="${c}"/>` : "").join("");
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size * 16}" height="${size * 16}" shape-rendering="crispEdges">${source.white ? `<rect width="${size}" height="${size}" fill="#ffffff"/>` : ""}${rects}</svg>`;
  }
  // Layer by layer, bottom to top: an eraser mask only ever cuts the
  // picture and strokes of its own layer, exactly as on the canvas.
  const { width, height, originX, originY } = source.sketch;
  const masks: string[] = [];
  const body: string[] = [];
  const cutBy = (id: string, erasers: Shape[], inner: string) => {
    if (!erasers.length) return inner;
    const cuts = erasers.map((e) => e.t === "eraser"
      ? `<path d="${pathOf(e.pts)}" fill="none" stroke="#000000" stroke-width="${e.w}" stroke-linecap="round" stroke-linejoin="round"/>`
      : e.t === "cut"
        ? `<polygon points="${e.pts.map((p) => `${num(p.x)},${num(p.y)}`).join(" ")}" fill="#000000"/>`
        : "").join("");
    masks.push(`<mask id="${id}" maskUnits="userSpaceOnUse" x="${originX}" y="${originY}" width="${width}" height="${height}"><rect x="${originX}" y="${originY}" width="${width}" height="${height}" fill="#ffffff"/>${cuts}</mask>`);
    return `<g mask="url(#${id})">${inner}</g>`;
  };
  source.sketch.layers.forEach((layer, li) => {
    if (!layer.visible) return;
    const parts: string[] = [];
    const img = layer.image ? source.sketchImages.get(layer.image.drawingId) : undefined;
    if (img) {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext("2d")?.drawImage(img, 0, 0);
      parts.push(cutBy(
        `m${li}-img`,
        layer.shapes.filter((e) => e.t === "eraser" || e.t === "cut"),
        `<image href="${c.toDataURL("image/png")}" x="${layer.image?.x ?? originX}" y="${layer.image?.y ?? originY}" width="${layer.image?.width ?? width}" height="${layer.image?.height ?? height}" preserveAspectRatio="xMidYMid meet"/>`,
      ));
    }
    layer.shapes.forEach((s, i) => {
      if (s.t === "eraser" || s.t === "cut") return;
      parts.push(cutBy(`m${li}-${i}`, layer.shapes.slice(i + 1).filter((e) => e.t === "eraser" || e.t === "cut"), shapeSvg(s)));
    });
    body.push(`<g opacity="${layer.opacity}">${parts.join("")}</g>`);
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${originX} ${originY} ${width} ${height}" width="${width}" height="${height}"><defs>${masks.join("")}</defs>${source.white ? `<rect x="${originX}" y="${originY}" width="${width}" height="${height}" fill="#ffffff"/>` : ""}${body.join("")}</svg>`;
}

// ---- PDF (one page, JPEG inside) ----
async function pdfBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  const jpeg = await canvasBlob(canvas, "image/jpeg", 0.92);
  if (!jpeg) throw new Error("PDF 没做出来，请再试一次。");
  const img = new Uint8Array(await jpeg.arrayBuffer());
  const pageW = 595;
  const pageH = Math.round((pageW * canvas.height) / canvas.width);
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const add = (v: string | Uint8Array) => {
    const b = typeof v === "string" ? enc.encode(v) : v;
    chunks.push(b);
    length += b.length;
  };
  const object = (n: number, body: string, stream?: Uint8Array) => {
    offsets[n] = length;
    add(`${n} 0 obj\n${body}\n`);
    if (stream) {
      add("stream\n");
      add(stream);
      add("\nendstream\n");
    }
    add("endobj\n");
  };
  add("%PDF-1.4\n");
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  object(4, `<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>`, img);
  const content = enc.encode(`q ${pageW} 0 0 ${pageH} 0 0 cm /Im0 Do Q`);
  object(5, `<< /Length ${content.length} >>`, content);
  const xref = length;
  add("xref\n0 6\n0000000000 65535 f \n");
  for (let i = 1; i <= 5; i++) add(`${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`);
  add(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(chunks as BlobPart[], { type: "application/pdf" });
}

// ---- PPTX (stored ZIP of Office XML) ----
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  data.forEach((b) => { c = (CRC_TABLE[(c ^ b) & 255] ?? 0) ^ (c >>> 8); });
  return (c ^ 0xffffffff) >>> 0;
}
function zipStore(
  files: { name: string; data: Uint8Array }[],
  type = "application/vnd.openxmlformats-officedocument.presentationml.presentation",
): Blob {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  files.forEach((f) => {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x800, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, f.data.length, true);
    local.setUint32(22, f.data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, f.data);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0x800, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, f.data.length, true);
    dir.setUint32(24, f.data.length, true);
    dir.setUint16(28, name.length, true);
    if (f.name.endsWith("/")) dir.setUint32(38, 0x10, true); // directory entry
    dir.setUint32(42, offset, true);
    central.push(new Uint8Array(dir.buffer), name);
    offset += 30 + name.length + f.data.length;
  });
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)] as BlobPart[], { type });
}

/** A plain stored ZIP for 素材管理 downloads. Names carry their folder path
 *  ("我的游戏/角色/小人.png"); a name ending in "/" keeps an empty folder. */
export async function zipBlob(files: { name: string; blob: Blob }[]): Promise<Blob> {
  const entries = await Promise.all(files.map(async (f) => ({
    name: f.name,
    data: new Uint8Array(await f.blob.arrayBuffer()),
  })));
  return zipStore(entries, "application/zip");
}

async function pptxBlob(canvas: HTMLCanvasElement, title: string): Promise<Blob> {
  const png = await canvasBlob(canvas, "image/png");
  if (!png) throw new Error("PPT 没做出来，请再试一次。");
  const enc = new TextEncoder();
  const xml = (body: string) => enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${body}`);
  const rels = (items: string) => xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`);
  const rel = (id: string, type: string, target: string) =>
    `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const P = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  const slideW = 12192000;
  const slideH = 6858000;
  const boxY = 1050000;
  const boxH = slideH - boxY - 350000;
  const boxW = slideW - 800000;
  const scale = Math.min(boxW / canvas.width, boxH / canvas.height);
  const w = Math.round(canvas.width * scale);
  const h = Math.round(canvas.height * scale);
  const x = Math.round((slideW - w) / 2);
  const y = boxY + Math.round((boxH - h) / 2);
  const theme = `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme"><a:themeElements>` +
    `<a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>` +
    ["dk2:1B2537", "lt2:E8EDF3", "accent1:E4572E", "accent2:2F6FD0", "accent3:2E9E5B", "accent4:F2C230", "accent5:7B4BC4", "accent6:5B6B80", "hlink:2F6FD0", "folHlink:7B4BC4"]
      .map((v) => { const [k, c] = v.split(":"); return `<a:${k}><a:srgbClr val="${c}"/></a:${k}>`; }).join("") +
    `</a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>` +
    `<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>` +
    `<a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>` +
    `<a:lnStyleLst>${"<a:ln w=\"9525\"><a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill></a:ln>".repeat(3)}</a:lnStyleLst>` +
    `<a:effectStyleLst>${"<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3)}</a:effectStyleLst>` +
    `<a:bgFillStyleLst>${"<a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill>".repeat(3)}</a:bgFillStyleLst></a:fmtScheme>` +
    `</a:themeElements></a:theme>`;
  return zipStore([
    { name: "[Content_Types].xml", data: xml(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>` +
      [["/ppt/presentation.xml", "presentationml.presentation.main+xml"], ["/ppt/slides/slide1.xml", "presentationml.slide+xml"],
       ["/ppt/slideLayouts/slideLayout1.xml", "presentationml.slideLayout+xml"], ["/ppt/slideMasters/slideMaster1.xml", "presentationml.slideMaster+xml"],
       ["/ppt/theme/theme1.xml", "theme+xml"]]
        .map(([part, type]) => `<Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}"/>`).join("") +
      `</Types>`) },
    { name: "_rels/.rels", data: rels(rel("rId1", "officeDocument", "ppt/presentation.xml")) },
    { name: "ppt/presentation.xml", data: xml(
      `<p:presentation ${P}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
      `<p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="${slideW}" cy="${slideH}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`) },
    { name: "ppt/_rels/presentation.xml.rels", data: rels(rel("rId1", "slideMaster", "slideMasters/slideMaster1.xml") + rel("rId2", "slide", "slides/slide1.xml")) },
    { name: "ppt/slideMasters/slideMaster1.xml", data: xml(
      `<p:sldMaster ${P}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
      `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>` +
      `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
      `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`) },
    { name: "ppt/slideMasters/_rels/slideMaster1.xml.rels", data: rels(rel("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml") + rel("rId2", "theme", "../theme/theme1.xml")) },
    { name: "ppt/slideLayouts/slideLayout1.xml", data: xml(
      `<p:sldLayout ${P} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
      `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`) },
    { name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", data: rels(rel("rId1", "slideMaster", "../slideMasters/slideMaster1.xml")) },
    { name: "ppt/theme/theme1.xml", data: xml(theme) },
    { name: "ppt/slides/slide1.xml", data: xml(
      `<p:sld ${P}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
      `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
      `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="500000" y="250000"/><a:ext cx="${slideW - 1000000}" cy="700000"/></a:xfrm>` +
      `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="zh-CN" sz="2800" b="1"/><a:t>${esc(title)}</a:t></a:r></a:p></p:txBody></p:sp>` +
      `<p:pic><p:nvPicPr><p:cNvPr id="3" name="Drawing"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
      `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>` +
      `</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`) },
    { name: "ppt/slides/_rels/slide1.xml.rels", data: rels(rel("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml") + rel("rId2", "image", "../media/image1.png")) },
    { name: "ppt/media/image1.png", data: new Uint8Array(await png.arrayBuffer()) },
  ]);
}

export async function makeExport(source: ExportSource, format: ExportFormat): Promise<Exported> {
  if (format === "svg") return { blob: new Blob([svgText(source)], { type: "image/svg+xml" }), ext: "svg" };
  if (format === "pdf") return { blob: await pdfBlob(largeRaster(source)), ext: "pdf" };
  if (format === "pptx") return { blob: await pptxBlob(largeRaster(source), source.title), ext: "pptx" };
  if (format === "gif") {
    if (source.mode === "pixel") {
      const scale = source.pixelSize === "original" ? 1 : Math.max(1, Math.round(512 / source.pixel.size));
      const canvases = source.pixel.frames.map((_, i) =>
        pixelCellsCanvas(pixelFrameCells(source.pixel, i), source.pixel.size, scale, source.white));
      return { blob: gifBlob(canvases), ext: "gif" };
    }
    return { blob: gifBlob([scaled(raster(source), 600)]), ext: "gif" };
  }
  if (format === "bmp") return { blob: bmpBlob(raster(source, true)), ext: "bmp" };
  if (format === "png") return pngExport(raster(source));
  const type = format === "webp" ? "image/webp" : "image/jpeg";
  const canvas = raster(source, format === "webp" ? source.white : true);
  const blob = await canvasBlob(canvas, type, 0.92);
  if (!blob || blob.type !== type) {
    return pngExport(raster(source), `这个浏览器不支持 ${format.toUpperCase()}，已自动改成 PNG`);
  }
  return { blob, ext: format };
}

// ---- 照片区 export: every common still format, honest fallbacks ----
export type PhotoExportFormat =
  | "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "svg" | "tiff" | "avif" | "heic" | "pdf";

/** Uncompressed baseline TIFF (RGB, one strip), written by hand. */
function tiffBlob(canvas: HTMLCanvasElement): Blob {
  const { width: w, height: h, data } = imageData(canvas);
  const entries = 9;
  const ifdAt = 8;
  const extraAt = ifdAt + 2 + entries * 12 + 4;
  const pixelsAt = extraAt + 6; // BitsPerSample array
  const bytes = new Uint8Array(pixelsAt + w * h * 3);
  const v = new DataView(bytes.buffer);
  bytes.set([0x49, 0x49]); v.setUint16(2, 42, true); v.setUint32(4, ifdAt, true);
  v.setUint16(ifdAt, entries, true);
  const entry = (i: number, tag: number, type: number, count: number, value: number) => {
    const at = ifdAt + 2 + i * 12;
    v.setUint16(at, tag, true); v.setUint16(at + 2, type, true);
    v.setUint32(at + 4, count, true); v.setUint32(at + 8, value, true);
  };
  entry(0, 256, 4, 1, w);            // ImageWidth
  entry(1, 257, 4, 1, h);            // ImageLength
  entry(2, 258, 3, 3, extraAt);      // BitsPerSample
  entry(3, 259, 3, 1, 1);            // Compression: none
  entry(4, 262, 3, 1, 2);            // Photometric: RGB
  entry(5, 273, 4, 1, pixelsAt);     // StripOffsets
  entry(6, 277, 3, 1, 3);            // SamplesPerPixel
  entry(7, 278, 4, 1, h);            // RowsPerStrip
  entry(8, 279, 4, 1, w * h * 3);    // StripByteCounts
  v.setUint16(extraAt, 8, true); v.setUint16(extraAt + 2, 8, true); v.setUint16(extraAt + 4, 8, true);
  let o = pixelsAt;
  for (let i = 0; i < data.length; i += 4) {
    bytes[o++] = data[i] ?? 0; bytes[o++] = data[i + 1] ?? 0; bytes[o++] = data[i + 2] ?? 0;
  }
  return new Blob([bytes.buffer as ArrayBuffer], { type: "image/tiff" });
}

function onWhite(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = canvas.width; c.height = canvas.height;
  const ctx = c.getContext("2d");
  if (ctx) { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(canvas, 0, 0); }
  return c;
}

export async function makePhotoExport(canvas: HTMLCanvasElement, format: PhotoExportFormat): Promise<Exported> {
  if (format === "png") return pngExport(canvas);
  if (format === "bmp") return { blob: bmpBlob(onWhite(canvas)), ext: "bmp" };
  if (format === "tiff") return { blob: tiffBlob(onWhite(canvas)), ext: "tiff" };
  if (format === "gif") return { blob: gifBlob([scaled(canvas, 800)]), ext: "gif" };
  if (format === "pdf") return { blob: await pdfBlob(onWhite(canvas)), ext: "pdf" };
  if (format === "svg") {
    const href = canvas.toDataURL("image/png");
    return {
      blob: new Blob([`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvas.width} ${canvas.height}" width="${canvas.width}" height="${canvas.height}"><image href="${href}" width="${canvas.width}" height="${canvas.height}"/></svg>`], { type: "image/svg+xml" }),
      ext: "svg",
    };
  }
  if (format === "heic") {
    // No browser can encode HEIC/HEIF; say so and hand over a JPEG instead.
    const blob = await canvasBlob(onWhite(canvas), "image/jpeg", 0.92);
    if (!blob) throw new Error("图片没做出来，请再试一次。");
    return { blob, ext: "jpg", fallback: "浏览器不能导出 HEIC/HEIF，已自动改成 JPG" };
  }
  const type = format === "webp" ? "image/webp" : format === "avif" ? "image/avif" : "image/jpeg";
  const blob = await canvasBlob(type === "image/jpeg" ? onWhite(canvas) : canvas, type, 0.92);
  if (!blob || blob.type !== type) {
    return pngExport(canvas, `这个浏览器不支持导出 ${format.toUpperCase()}，已自动改成 PNG`);
  }
  return { blob, ext: format };
}
