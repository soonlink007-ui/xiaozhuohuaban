// Turning things into each other: voxels -> a smoothed real item (outer skin
// + Taubin smoothing), a smooth model or a photo -> voxels at a
// chosen coarseness, and reading an STL file the user picks. All written here,
// no library, and all of it runs on the phone in well under a second.
import { GRID, MAX_VOXELS, MAX_Y, type MeshData, type Voxel } from "./threeScene";

type Vec = [number, number, number];
const hex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
const rgb = (c: string): Vec => {
  const n = parseInt(c.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

// ---- voxels -> smooth item ----
/** One click: the blocky item becomes a rounded, closed, printable mesh.
 *  It starts from the blocks' own outer skin (buried faces dropped, corners
 *  shared) and rounds that, so the item keeps its size and thin parts stay
 *  parts. The voxels themselves are untouched, so switching back loses nothing. */
export function smoothVoxels(voxels: Voxel[]): MeshData | null {
  if (!voxels.length) return null;
  const occupied = new Set(voxels.map((v) => `${v.x},${v.y},${v.z}`));
  const has = (x: number, y: number, z: number) => occupied.has(`${x},${y},${z}`);
  const vertexAt = new Map<string, number>();
  const points: Vec[] = [];
  const tint: { sum: Vec; n: number }[] = [];
  const quads: number[][] = [];
  const vertex = (p: Vec, colour: string) => {
    const key = p.join(",");
    let id = vertexAt.get(key);
    if (id === undefined) {
      id = points.length;
      vertexAt.set(key, id);
      points.push(p);
      tint.push({ sum: [0, 0, 0], n: 0 });
    }
    const entry = tint[id] as { sum: Vec; n: number };
    const [r, g, b] = rgb(colour);
    entry.sum[0] += r; entry.sum[1] += g; entry.sum[2] += b;
    entry.n++;
    return id;
  };
  voxels.forEach((v) => {
    const x0 = v.x, x1 = v.x + 1, y0 = v.y, y1 = v.y + 1, z0 = v.z, z1 = v.z + 1;
    const faces: [boolean, Vec[]][] = [
      [!has(v.x, v.y + 1, v.z), [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]]],
      [!has(v.x, v.y - 1, v.z), [[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]]],
      [!has(v.x, v.y, v.z + 1), [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]],
      [!has(v.x, v.y, v.z - 1), [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]]],
      [!has(v.x + 1, v.y, v.z), [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]]],
      [!has(v.x - 1, v.y, v.z), [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]]],
    ];
    faces.forEach(([shown, corners]) => {
      if (shown) quads.push(corners.map((p) => vertex(p, v.color)));
    });
  });
  if (!quads.length) return null;
  const indices: number[] = [];
  quads.forEach(([a, b, c, d]) => indices.push(a as number, b as number, c as number, a as number, c as number, d as number));

  // Taubin smoothing: round the corners off without shrinking the item away.
  // Anything resting on the ground keeps a flat base, so it still prints and
  // still stands up in a game.
  const neighbours: Set<number>[] = points.map(() => new Set<number>());
  quads.forEach((q) => q.forEach((a, i) => {
    const b = q[(i + 1) % 4] as number;
    neighbours[a]?.add(b);
    neighbours[b]?.add(a);
  }));
  const grounded = points.map((p) => p[1] < 0.01);
  let current = points;
  const pass = (factor: number) => {
    const before = current;
    current = before.map((p, i) => {
      const near = [...(neighbours[i] ?? [])];
      if (!near.length) return p;
      const avg: Vec = [0, 0, 0];
      near.forEach((n) => [0, 1, 2].forEach((m) => { avg[m] = (avg[m] ?? 0) + (before[n]?.[m] ?? 0) / near.length; }));
      const next = p.map((v, m) => v + factor * ((avg[m] ?? v) - v)) as Vec;
      if (grounded[i]) next[1] = 0;
      return next;
    });
  };
  for (let i = 0; i < 6; i++) {
    pass(0.5);
    pass(-0.53);
  }
  return {
    positions: current.flatMap((p) => p.map((v) => Math.round(v * 1000) / 1000)),
    indices,
    colors: tint.map(({ sum, n }) => (n ? hex(sum[0] / n, sum[1] / n, sum[2] / n) : "#b08d55")),
  };
}

// ---- smooth model -> voxels ----
/** Voxelize a mesh so its longest side is `resolution` blocks: 粗 16, 中 24, 细 32. */
export function voxelizeMesh(mesh: MeshData, resolution: number, fallbackColor: string): Voxel[] {
  if (mesh.positions.length < 9) return [];
  const lo: Vec = [Infinity, Infinity, Infinity];
  const hi: Vec = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    [0, 1, 2].forEach((m) => {
      const v = mesh.positions[i + m] ?? 0;
      lo[m] = Math.min(lo[m] ?? v, v);
      hi[m] = Math.max(hi[m] ?? v, v);
    });
  }
  const size: Vec = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const longest = Math.max(...size) || 1;
  const cell = longest / resolution;
  const cells = new Map<string, Voxel>();
  const point = (i: number): Vec => [mesh.positions[i * 3] ?? 0, mesh.positions[i * 3 + 1] ?? 0, mesh.positions[i * 3 + 2] ?? 0];
  const mark = (p: Vec, colour: string) => {
    const x = Math.floor((p[0] - lo[0]) / cell) - Math.floor(Math.min(GRID * 2, Math.ceil(size[0] / cell)) / 2);
    const y = Math.floor((p[1] - lo[1]) / cell);
    const z = Math.floor((p[2] - lo[2]) / cell) - Math.floor(Math.min(GRID * 2, Math.ceil(size[2] / cell)) / 2);
    if (x < -GRID || x >= GRID || z < -GRID || z >= GRID || y < 0 || y > MAX_Y) return;
    const key = `${x},${y},${z}`;
    if (!cells.has(key) && cells.size < MAX_VOXELS) cells.set(key, { x, y, z, color: colour });
  };
  for (let t = 0; t + 2 < mesh.indices.length; t += 3) {
    const ids = [mesh.indices[t] ?? 0, mesh.indices[t + 1] ?? 0, mesh.indices[t + 2] ?? 0];
    const [a, b, c] = ids.map(point) as [Vec, Vec, Vec];
    const edge = Math.max(
      Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
      Math.hypot(b[0] - c[0], b[1] - c[1], b[2] - c[2]),
      Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]),
    );
    const steps = Math.min(64, Math.max(1, Math.ceil(edge / (cell * 0.45))));
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j <= steps - i; j++) {
        const u = i / steps;
        const v = j / steps;
        const w = 1 - u - v;
        const nearest = w >= u && w >= v ? ids[0] : u >= v ? ids[1] : ids[2];
        mark(
          [0, 1, 2].map((m) => (a[m] ?? 0) * w + (b[m] ?? 0) * u + (c[m] ?? 0) * v) as Vec,
          mesh.colors?.[nearest ?? 0] ?? fallbackColor,
        );
      }
    }
  }
  return [...cells.values()];
}

// ---- photo -> voxels ----
/** A photo becomes a pixel item standing up: its colours, its outline, and a
 *  little relief from light and shade. A plain background is dropped. It is a
 *  front view you then build on, not a scan of the back. */
export async function voxelizeImage(src: string, resolution: number): Promise<Voxel[]> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("这张图读不出来"));
    img.src = src;
  });
  const scale = resolution / Math.max(img.naturalWidth, img.naturalHeight, 1);
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("这张图读不出来");
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const pixel = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0, data[i + 3] ?? 0] as const;
  };
  // Only call it a background when the four corners agree, so a photo of a
  // scene keeps its scene.
  const corners = [pixel(0, 0), pixel(w - 1, 0), pixel(0, h - 1), pixel(w - 1, h - 1)];
  const bg = [0, 1, 2].map((m) => corners.reduce((a, c) => a + (c[m] ?? 0), 0) / 4);
  const plainBackground = corners.every((c) => Math.hypot((c[0] ?? 0) - (bg[0] ?? 0), (c[1] ?? 0) - (bg[1] ?? 0), (c[2] ?? 0) - (bg[2] ?? 0)) < 42);
  const voxels: Voxel[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = pixel(x, y);
      if (a < 40) continue;
      if (plainBackground && Math.hypot(r - (bg[0] ?? 0), g - (bg[1] ?? 0), b - (bg[2] ?? 0)) < 34) continue;
      const light = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      const depth = 1 + Math.round((1 - light) * 2);
      for (let z = 0; z < depth && voxels.length < MAX_VOXELS; z++) {
        voxels.push({ x: x - Math.floor(w / 2), y: h - 1 - y, z: z - 1, color: hex(r, g, b) });
      }
    }
  }
  return voxels;
}

// ---- an STL the user picks ----
export function parseStl(buffer: ArrayBuffer): MeshData {
  const triangles: Vec[][] = [];
  const view = new DataView(buffer);
  const binaryCount = buffer.byteLength >= 84 ? view.getUint32(80, true) : 0;
  if (binaryCount > 0 && 84 + binaryCount * 50 <= buffer.byteLength) {
    for (let i = 0; i < binaryCount; i++) {
      const base = 84 + i * 50 + 12;
      triangles.push([0, 1, 2].map((v) => [0, 1, 2].map((m) => view.getFloat32(base + v * 12 + m * 4, true)) as Vec));
    }
  } else {
    const text = new TextDecoder().decode(buffer);
    const found = [...text.matchAll(/vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/g)];
    for (let i = 0; i + 2 < found.length; i += 3) {
      triangles.push([0, 1, 2].map((v) => [1, 2, 3].map((m) => Number(found[i + v]?.[m] ?? 0)) as Vec));
    }
  }
  if (!triangles.length) throw new Error("这个文件里没读到模型，换一个 STL 试试");
  if (triangles.length > 30_000) {
    throw new Error(`这个模型有 ${triangles.length} 个三角面，太细了，手机带不动；先在切片软件里简化到 3 万面以内再放进来`);
  }
  // STL is Z up; the scene is Y up. Fit it to the board and stand it on the ground.
  const turned = triangles.map((t) => t.map(([x, y, z]) => [x, z, -y] as Vec));
  const lo: Vec = [Infinity, Infinity, Infinity];
  const hi: Vec = [-Infinity, -Infinity, -Infinity];
  turned.flat().forEach((p) => p.forEach((v, m) => {
    lo[m] = Math.min(lo[m] ?? v, v);
    hi[m] = Math.max(hi[m] ?? v, v);
  }));
  const longest = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
  const s = 20 / longest;
  const positions: number[] = [];
  const indices: number[] = [];
  const seen = new Map<string, number>();
  turned.flat().forEach((p) => {
    const placed: Vec = [
      (p[0] - (lo[0] + hi[0]) / 2) * s,
      (p[1] - lo[1]) * s,
      (p[2] - (lo[2] + hi[2]) / 2) * s,
    ];
    const key = placed.map((v) => v.toFixed(4)).join(",");
    let id = seen.get(key);
    if (id === undefined) {
      id = positions.length / 3;
      seen.set(key, id);
      positions.push(...placed.map((v) => Math.round(v * 1000) / 1000));
    }
    indices.push(id);
  });
  return { positions, indices };
}
