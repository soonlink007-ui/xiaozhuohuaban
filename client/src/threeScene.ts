// 3D scene data plus STL / 3MF / OBJ / GLB export, written from scratch.
// One scene, three representations kept side by side so nothing is ever lost
// by switching: 像素3D voxels (Minecraft-style blocks), a smoothed mesh made
// from those voxels, and the original smooth model (the earphone holder or an
// imported STL). 联动 (syncViews, on by default) keeps the two tabs following
// each other; off, each side keeps its own state and 3D objects/lines stay in 3D.
import { uid, type PixelDoc } from "./drawing";
import { earphoneMesh } from "./earphoneModel";

export type BlockId =
  | "grass" | "dirt" | "stone" | "log" | "planks" | "leaves"
  | "sand" | "brick" | "glass" | "snow" | "gold" | "diamond";

/** Block palette. `color` is the flat colour used in exports and smoothing;
 *  the 16x16 pixel faces themselves are painted in voxelBlocks.ts. */
export const BLOCKS: { id: BlockId; label: string; color: string }[] = [
  { id: "grass", label: "草方块", color: "#5d9c3a" },
  { id: "dirt", label: "泥土", color: "#79553a" },
  { id: "stone", label: "石头", color: "#7d7d7d" },
  { id: "log", label: "原木", color: "#6b5436" },
  { id: "planks", label: "木板", color: "#b08d55" },
  { id: "leaves", label: "树叶", color: "#3d6b22" },
  { id: "sand", label: "沙子", color: "#dcd29b" },
  { id: "brick", label: "砖块", color: "#96604f" },
  { id: "glass", label: "玻璃", color: "#cfe8ec" },
  { id: "snow", label: "雪", color: "#f2f7f7" },
  { id: "gold", label: "金块", color: "#f2c531" },
  { id: "diamond", label: "钻石", color: "#5fe3d8" },
];
export const blockColor = (id: BlockId) => BLOCKS.find((b) => b.id === id)?.color ?? "#2f6fd0";

export type Voxel = { x: number; y: number; z: number; color: string; block?: BlockId };
export type SceneObject = {
  id: string;
  type: "box" | "sphere" | "cylinder";
  x: number;
  y: number;
  z: number;
  scale: number;
  color: string;
};
export type SceneLine = { id: string; color: string; height: number; points: { x: number; z: number }[] };
/** A triangle mesh in scene units; colors, when present, are per vertex. */
export type MeshData = { positions: number[]; indices: number[]; colors?: string[] };
/** The original smooth model: the built-in earphone holder, or an imported STL. */
export type SceneModel = {
  kind: "earphone" | "mesh";
  name: string;
  mesh?: MeshData;
  x: number;
  y: number;
  z: number;
  scale: number;
  rotY: number; // radians
  tilt: boolean; // tipped 90 degrees, for models that arrive lying down
  color: string;
};
/** voxel = 像素3D blocks, smooth = voxels smoothed into a real item, model = the original. */
export type ThreeView = "voxel" | "smooth" | "model";
/** The buildable room, in blocks: width × depth × height. It belongs to
 *  the project document (so every device syncs it), unlike each screen's
 *  temporary camera. Expanding only moves the walls/ceiling outward. */
export type ThreeSpace = { width: number; depth: number; height: number };
export type ThreeDoc = {
  kind: "three";
  space: ThreeSpace;
  voxels: Voxel[];
  objects: SceneObject[];
  lines: SceneLine[];
  view: ThreeView;
  model: SceneModel | null;
  smooth: MeshData | null;
  /** 联动开关: true (default) = 像素3D and 3D follow each other. */
  syncViews: boolean;
  /** Which side is out of date after the last edit, applied when linked. */
  syncPending: "smooth" | "voxels" | null;
  /** The blocks came from voxelizing the original model, so a linked model
   *  change may re-voxelize them. A separate block work is never overwritten. */
  voxelsFromModel: boolean;
};

export const GRID = 16; // default half-width: x/z cells run -16..15
export const MAX_Y = 31; // default top cell; the default room is 32×32×32
export const MAX_VOXELS = 6000;
export const DEFAULT_SPACE: ThreeSpace = { width: 32, depth: 32, height: 32 };
export const MAX_SPACE = 128;
export const FLOOR_EXPAND = 8; // blocks added on each of the four sides
export const HEIGHT_EXPAND = 16;
/** The smooth 3D side is not made of blocks: a mesh vertex coordinate is
 *  stored to 0.001 of a block (see round3 below), so one block divides
 *  into this many distinguishable steps on each axis. That is coordinate
 *  precision, not a pile of points — how fine a model really is depends
 *  on its triangles (at most 60,000 vertices / 80,000 triangles here). */
export const COORDINATE_STEPS_PER_BLOCK = 1000;

/** The room measured at the smooth side's real coordinate precision:
 *  the default 32×32×32-block room is 32000×32000×32000 steps, and the
 *  numbers follow the room when the floor or height is expanded. */
export function threePrecisionSteps(space: ThreeSpace): ThreeSpace {
  const room = normalizeSpace(space);
  return {
    width: room.width * COORDINATE_STEPS_PER_BLOCK,
    depth: room.depth * COORDINATE_STEPS_PER_BLOCK,
    height: room.height * COORDINATE_STEPS_PER_BLOCK,
  };
}

export function normalizeSpace(input?: Partial<ThreeSpace> | null): ThreeSpace {
  const even = (v: unknown) => {
    const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v / 2) * 2 : 32;
    return Math.min(MAX_SPACE, Math.max(32, n));
  };
  const height = typeof input?.height === "number" && Number.isFinite(input.height)
    ? Math.round(input.height)
    : 32;
  return {
    width: even(input?.width),
    depth: even(input?.depth),
    height: Math.min(MAX_SPACE, Math.max(32, height)),
  };
}

export function threeBounds(space: ThreeSpace) {
  const room = normalizeSpace(space);
  return {
    ...room,
    minX: -room.width / 2,
    maxX: room.width / 2,
    minZ: -room.depth / 2,
    maxZ: room.depth / 2,
  };
}

export function emptyThree(): ThreeDoc {
  return { kind: "three", space: { ...DEFAULT_SPACE }, voxels: [], objects: [], lines: [], view: "voxel", model: null, smooth: null, syncViews: true, syncPending: null, voxelsFromModel: false };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : 0));
const color = (v: unknown) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : "#2f6fd0");
const round3 = (v: number) => Math.round(v * COORDINATE_STEPS_PER_BLOCK) / COORDINATE_STEPS_PER_BLOCK;

function normalizeMesh(input: MeshData | null | undefined): MeshData | null {
  if (!input || !Array.isArray(input.positions) || !Array.isArray(input.indices)) return null;
  const positions = input.positions.slice(0, 180_000).map((v) => round3(clamp(v, -200, 200)));
  const count = Math.floor(positions.length / 3);
  const kept = input.indices.slice(0, 240_000).filter((i) => Number.isInteger(i) && i >= 0 && i < count);
  const indices = kept.slice(0, Math.floor(kept.length / 3) * 3);
  if (count < 3 || indices.length < 3) return null;
  // A mesh written from chat can arrive a few vertex colours short (the duck
  // had 214 colours for 216 vertices). Never throw the whole colour list away
  // for that — the mesh then fell back to one flat earth colour, eyes, beak
  // and body alike. Keep every colour given and give a missing or unreadable
  // vertex the colour most of its triangle neighbours carry, so a black eye
  // missing its tip stays black.
  const given = Array.isArray(input.colors)
    ? input.colors.slice(0, count).map((c) => (typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? c : null))
    : [];
  let colors: string[] | undefined;
  if (given.some(Boolean)) {
    const filled: (string | null)[] = Array.from({ length: count }, (_, i) => given[i] ?? null);
    // A short colour list is not always just a truncated tail: when a model
    // is assembled part by part and an early part gets a few colours too
    // few, every later colour shifts forward (the duck arrived with 376
    // colours for 384 vertices, so the last 8 beak vertices carried the
    // eyes' black — a black patch on top of the orange beak, not shadow,
    // normals or backfaces). The shift has a clear signature: a separate
    // part (connected component) ends in a short run of the next part's
    // main colour. Give that run back its own part's main colour. A full
    // colour list is never touched, so deliberately painted detail stays.
    if (given.length < count) {
      const parent = Array.from({ length: count }, (_, i) => i);
      const find = (a: number): number => {
        let r = a;
        while ((parent[r] ?? r) !== r) r = parent[r] ?? r;
        while ((parent[a] ?? a) !== r) { const n = parent[a] ?? a; parent[a] = r; a = n; }
        return r;
      };
      for (let t = 0; t + 2 < indices.length; t += 3) {
        const a = indices[t] ?? 0;
        parent[find(a)] = find(indices[t + 1] ?? 0);
        parent[find(a)] = find(indices[t + 2] ?? 0);
      }
      const parts = new Map<number, number[]>();
      for (let i = 0; i < count; i++) {
        const r = find(i);
        parts.set(r, [...(parts.get(r) ?? []), i]);
      }
      const ordered = [...parts.values()].sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
      const mainOf = (ids: number[]): string | null => {
        const tally = new Map<string, number>();
        ids.forEach((id) => { const c = filled[id]; if (c) tally.set(c, (tally.get(c) ?? 0) + 1); });
        return [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      };
      const mains = ordered.map(mainOf);
      ordered.forEach((ids, p) => {
        const main = mains[p];
        if (!main) return;
        const later = new Set(mains.slice(p + 1).filter(Boolean) as string[]);
        const before = new Set(mains.slice(0, p).filter(Boolean) as string[]);
        // Only a minority run at the very end/start of the part, in a
        // neighbouring part's main colour, counts as shift spill.
        let end = ids.length;
        while (end > 0) {
          const c = filled[ids[end - 1] ?? -1];
          if (!c || c === main || !later.has(c)) break;
          end--;
        }
        if (ids.length - end < ids.length / 2) ids.slice(end).forEach((id) => { filled[id] = main; });
        let start = 0;
        while (start < ids.length) {
          const c = filled[ids[start] ?? -1];
          if (!c || c === main || !before.has(c)) break;
          start++;
        }
        if (start < ids.length / 2) ids.slice(0, start).forEach((id) => { filled[id] = main; });
      });
    }
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const ids = [indices[t] ?? 0, indices[t + 1] ?? 0, indices[t + 2] ?? 0];
      ids.forEach((id) => {
        if (filled[id]) return;
        const near = ids.filter((o) => o !== id).map((o) => filled[o]).filter(Boolean) as string[];
        if (near.length) filled[id] = near.sort((a, b) => near.filter((c) => c === b).length - near.filter((c) => c === a).length)[0] ?? null;
      });
    }
    const last = [...filled].reverse().find(Boolean) ?? "#2f6fd0";
    colors = filled.map((c) => c ?? last);
  }
  return { positions: positions.slice(0, count * 3), indices, ...(colors ? { colors } : {}) };
}

export function normalizeThreeDoc(input: Partial<ThreeDoc>): ThreeDoc {
  const space = normalizeSpace(input.space);
  const bounds = threeBounds(space);
  const seen = new Set<string>();
  const voxels: Voxel[] = [];
  (Array.isArray(input.voxels) ? input.voxels : []).forEach((v) => {
    const block = BLOCKS.some((b) => b.id === v.block) ? v.block : undefined;
    const voxel: Voxel = {
      x: Math.round(clamp(v.x, bounds.minX, bounds.maxX - 1)),
      y: Math.round(clamp(v.y, 0, space.height - 1)),
      z: Math.round(clamp(v.z, bounds.minZ, bounds.maxZ - 1)),
      color: block ? blockColor(block) : color(v.color),
      ...(block ? { block } : {}),
    };
    const k = `${voxel.x},${voxel.y},${voxel.z}`;
    if (!seen.has(k) && voxels.length < MAX_VOXELS) {
      seen.add(k);
      voxels.push(voxel);
    }
  });
  const rawModel = input.model;
  const modelMesh = rawModel?.kind === "mesh" ? normalizeMesh(rawModel.mesh) : null;
  const model: SceneModel | null = rawModel && (rawModel.kind === "earphone" || modelMesh)
    ? {
        kind: rawModel.kind === "earphone" ? "earphone" : "mesh",
        name: typeof rawModel.name === "string" && rawModel.name ? rawModel.name.slice(0, 60) : "模型",
        ...(modelMesh ? { mesh: modelMesh } : {}),
        x: clamp(rawModel.x, bounds.minX, bounds.maxX),
        y: clamp(rawModel.y, 0, space.height),
        z: clamp(rawModel.z, bounds.minZ, bounds.maxZ),
        scale: clamp(rawModel.scale || 1, 0.2, 4),
        rotY: Number.isFinite(rawModel.rotY) ? rawModel.rotY : 0,
        tilt: rawModel.tilt === true,
        color: color(rawModel.color),
      }
    : null;
  return {
    kind: "three",
    space,
    voxels,
    objects: (Array.isArray(input.objects) ? input.objects : []).slice(0, 40).map((o) => ({
      id: o.id || uid(),
      type: o.type === "sphere" || o.type === "cylinder" ? o.type : "box",
      x: clamp(o.x, bounds.minX, bounds.maxX),
      y: clamp(o.y, 0, space.height),
      z: clamp(o.z, bounds.minZ, bounds.maxZ),
      scale: clamp(o.scale || 1, 0.4, 3),
      color: color(o.color),
    })),
    lines: (Array.isArray(input.lines) ? input.lines : []).slice(0, 40).map((l) => ({
      id: l.id || uid(),
      color: color(l.color),
      height: clamp(l.height ?? 1, 0, space.height),
      points: (Array.isArray(l.points) ? l.points : []).slice(0, 120).map((p) => ({
        x: clamp(p.x, bounds.minX, bounds.maxX),
        z: clamp(p.z, bounds.minZ, bounds.maxZ),
      })),
    })).filter((l) => l.points.length > 1),
    view: input.view === "smooth" || input.view === "model" ? input.view : "voxel",
    model,
    smooth: normalizeMesh(input.smooth),
    // Drawings saved before the switch existed are linked, the default.
    syncViews: input.syncViews !== false,
    syncPending: input.syncPending === "smooth" || input.syncPending === "voxels" ? input.syncPending : null,
    voxelsFromModel: input.voxelsFromModel === true && Boolean(model),
  };
}

/** What is actually on screen: a smooth view with no smoothed mesh yet falls
 *  back to the original model rather than showing an empty scene. */
export function shownView(doc: ThreeDoc): ThreeView {
  if (doc.view === "smooth" && !doc.smooth && doc.model) return "model";
  if (doc.view === "model" && !doc.model) return doc.smooth ? "smooth" : "voxel";
  return doc.view;
}

/** The model's mesh with its move / turn / size applied, sitting on the ground. */
export function placedModelMesh(model: SceneModel): MeshData {
  const base = model.kind === "earphone" ? earphoneMesh() : model.mesh ?? { positions: [], indices: [] };
  const cos = Math.cos(model.rotY);
  const sin = Math.sin(model.rotY);
  const points: [number, number, number][] = [];
  let minY = Infinity;
  for (let i = 0; i < base.positions.length; i += 3) {
    let x = base.positions[i] ?? 0;
    let y = base.positions[i + 1] ?? 0;
    let z = base.positions[i + 2] ?? 0;
    if (model.tilt) [y, z] = [-z, y];
    x *= model.scale; y *= model.scale; z *= model.scale;
    const rx = x * cos + z * sin;
    const rz = -x * sin + z * cos;
    minY = Math.min(minY, y);
    points.push([rx, y, rz]);
  }
  const lift = Number.isFinite(minY) ? -minY : 0;
  return {
    positions: points.flatMap(([x, y, z]) => [x + model.x, y + lift + model.y, z + model.z]),
    indices: base.indices,
    ...(base.colors ? { colors: base.colors } : {}),
  };
}

/** Stand the current 像素2D drawing up as a voxel wall (at most 32x32). */
export function pixelToVoxels(pixel: PixelDoc): Voxel[] {
  const n = Math.min(32, pixel.size);
  const block = pixel.size / n;
  const voxels: Voxel[] = [];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let picked: string | null = null;
      for (let by = 0; by < block && !picked; by++) {
        for (let bx = 0; bx < block && !picked; bx++) {
          picked = pixel.cells[Math.floor(y * block + by) * pixel.size + Math.floor(x * block + bx)] ?? null;
        }
      }
      if (picked && voxels.length < MAX_VOXELS) {
        voxels.push({ x: x - Math.floor(n / 2), y: n - 1 - y, z: 0, color: picked });
      }
    }
  }
  return voxels;
}

// ---- triangles shared by every model format ----
export type Vec = [number, number, number];
type Tri = { p: [Vec, Vec, Vec]; color: string; colors?: [string, string, string]; normals?: [Vec, Vec, Vec] };
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function normalOf(t: Tri): Vec {
  const n = cross(sub(t.p[1], t.p[0]), sub(t.p[2], t.p[0]));
  const len = Math.hypot(...n) || 1;
  return [n[0] / len, n[1] / len, n[2] / len];
}
function quad(out: Tri[], a: Vec, b: Vec, c: Vec, d: Vec, col: string) {
  out.push({ p: [a, b, c], color: col }, { p: [a, c, d], color: col });
}

/** Smooth per-vertex normals, so a smoothed item stays smooth in Blender too. */
export function meshNormals(mesh: MeshData): number[] {
  const normals = new Array<number>(mesh.positions.length).fill(0);
  const at = (i: number): Vec => [mesh.positions[i * 3] ?? 0, mesh.positions[i * 3 + 1] ?? 0, mesh.positions[i * 3 + 2] ?? 0];
  for (let t = 0; t + 2 < mesh.indices.length; t += 3) {
    const ids = [mesh.indices[t] ?? 0, mesh.indices[t + 1] ?? 0, mesh.indices[t + 2] ?? 0];
    const [a, b, c] = ids.map(at) as [Vec, Vec, Vec];
    const n = cross(sub(b, a), sub(c, a));
    ids.forEach((id) => {
      normals[id * 3] = (normals[id * 3] ?? 0) + n[0];
      normals[id * 3 + 1] = (normals[id * 3 + 1] ?? 0) + n[1];
      normals[id * 3 + 2] = (normals[id * 3 + 2] ?? 0) + n[2];
    });
  }
  for (let i = 0; i < normals.length; i += 3) {
    const len = Math.hypot(normals[i] ?? 0, normals[i + 1] ?? 0, normals[i + 2] ?? 0) || 1;
    normals[i] = (normals[i] ?? 0) / len;
    normals[i + 1] = (normals[i + 1] ?? 0) / len;
    normals[i + 2] = (normals[i + 2] ?? 0) / len;
  }
  return normals;
}

function meshTriangles(out: Tri[], mesh: MeshData, fallback: string) {
  const normals = meshNormals(mesh);
  const vec = (arr: number[], i: number): Vec => [arr[i * 3] ?? 0, arr[i * 3 + 1] ?? 0, arr[i * 3 + 2] ?? 0];
  for (let t = 0; t + 2 < mesh.indices.length; t += 3) {
    const ids = [mesh.indices[t] ?? 0, mesh.indices[t + 1] ?? 0, mesh.indices[t + 2] ?? 0];
    const colors = mesh.colors
      ? (ids.map((id) => mesh.colors?.[id] ?? fallback) as [string, string, string])
      : undefined;
    out.push({
      p: ids.map((id) => vec(mesh.positions, id)) as [Vec, Vec, Vec],
      color: colors?.[0] ?? fallback,
      ...(colors ? { colors } : {}),
      normals: ids.map((id) => vec(normals, id)) as [Vec, Vec, Vec],
    });
  }
}

function box(out: Tri[], cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, col: string) {
  const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2;
  quad(out, [x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], col);
  quad(out, [x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], col);
  quad(out, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], col);
  quad(out, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], col);
  quad(out, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], col);
  quad(out, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], col);
}

/** Voxels as one watertight solid: full-size blocks, buried faces dropped, so
 *  a slicer sees a real item and a game engine is not fed hidden geometry. */
function voxelTriangles(out: Tri[], voxels: Voxel[]) {
  const occupied = new Set(voxels.map((v) => `${v.x},${v.y},${v.z}`));
  voxels.forEach((v) => {
    const x0 = v.x, x1 = v.x + 1, y0 = v.y, y1 = v.y + 1, z0 = v.z, z1 = v.z + 1;
    const has = (x: number, y: number, z: number) => occupied.has(`${x},${y},${z}`);
    if (!has(v.x, v.y + 1, v.z)) quad(out, [x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], v.color);
    if (!has(v.x, v.y - 1, v.z)) quad(out, [x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], v.color);
    if (!has(v.x, v.y, v.z + 1)) quad(out, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], v.color);
    if (!has(v.x, v.y, v.z - 1)) quad(out, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], v.color);
    if (!has(v.x + 1, v.y, v.z)) quad(out, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], v.color);
    if (!has(v.x - 1, v.y, v.z)) quad(out, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], v.color);
  });
}

function sphere(out: Tri[], cx: number, cy: number, cz: number, r: number, col: string) {
  const seg = 14;
  const rings = 9;
  const point = (i: number, j: number): Vec => {
    const theta = (i / seg) * Math.PI * 2;
    const phi = (j / rings) * Math.PI;
    return [cx + r * Math.sin(phi) * Math.cos(theta), cy + r * Math.cos(phi), cz + r * Math.sin(phi) * Math.sin(theta)];
  };
  for (let j = 0; j < rings; j++) {
    for (let i = 0; i < seg; i++) quad(out, point(i, j), point(i + 1, j), point(i + 1, j + 1), point(i, j + 1), col);
  }
}
function cylinder(out: Tri[], cx: number, cy: number, cz: number, r: number, h: number, col: string) {
  const seg = 14;
  const y0 = cy - h / 2;
  const y1 = cy + h / 2;
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    const b = ((i + 1) / seg) * Math.PI * 2;
    const p = (t: number, y: number): Vec => [cx + r * Math.cos(t), y, cz + r * Math.sin(t)];
    quad(out, p(a, y0), p(b, y0), p(b, y1), p(a, y1), col);
    out.push({ p: [[cx, y1, cz], p(a, y1), p(b, y1)], color: col });
    out.push({ p: [[cx, y0, cz], p(b, y0), p(a, y0)], color: col });
  }
}
function tube(out: Tri[], a: Vec, b: Vec, r: number, col: string) {
  const axis = sub(b, a);
  const len = Math.hypot(...axis);
  if (len < 0.001) return;
  const dir: Vec = [axis[0] / len, axis[1] / len, axis[2] / len];
  const helper: Vec = Math.abs(dir[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u0 = cross(dir, helper);
  const ul = Math.hypot(...u0) || 1;
  const u: Vec = [u0[0] / ul, u0[1] / ul, u0[2] / ul];
  const v = cross(dir, u);
  const seg = 7;
  const ring = (c: Vec, i: number): Vec => {
    const t = (i / seg) * Math.PI * 2;
    return [0, 1, 2].map((k) => (c[k] ?? 0) + r * (Math.cos(t) * (u[k] ?? 0) + Math.sin(t) * (v[k] ?? 0))) as Vec;
  };
  for (let i = 0; i < seg; i++) quad(out, ring(a, i), ring(a, i + 1), ring(b, i + 1), ring(b, i), col);
}

/** Exactly what is on screen, so the exported file is the thing you were looking at. */
export function sceneTriangles(doc: ThreeDoc): Tri[] {
  const out: Tri[] = [];
  const view = shownView(doc);
  if (view === "voxel") voxelTriangles(out, doc.voxels);
  else if (view === "smooth" && doc.smooth) meshTriangles(out, doc.smooth, "#b08d55");
  else if (doc.model) meshTriangles(out, placedModelMesh(doc.model), doc.model.color);
  // Unlinked, the 3D objects and lines belong to the 3D side only.
  const sceneItems = view !== "voxel" || doc.syncViews;
  (sceneItems ? doc.objects : []).forEach((o) => {
    if (o.type === "box") box(out, o.x, o.y, o.z, 1.2 * o.scale, 1.2 * o.scale, 1.2 * o.scale, o.color);
    else if (o.type === "sphere") sphere(out, o.x, o.y, o.z, 0.7 * o.scale, o.color);
    else cylinder(out, o.x, o.y, o.z, 0.55 * o.scale, 1.5 * o.scale, o.color);
  });
  (sceneItems ? doc.lines : []).forEach((l) => {
    for (let i = 1; i < l.points.length; i++) {
      const a = l.points[i - 1];
      const b = l.points[i];
      if (a && b) tube(out, [a.x, l.height + 0.08, a.z], [b.x, l.height + 0.08, b.z], 0.08, l.color);
    }
  });
  return out;
}

/** Size of the shown item in scene units, for the export size controls. */
export function sceneSize(doc: ThreeDoc): { x: number; y: number; z: number } {
  const tris = sceneTriangles(doc);
  if (!tris.length) return { x: 0, y: 0, z: 0 };
  const min: Vec = [Infinity, Infinity, Infinity];
  const max: Vec = [-Infinity, -Infinity, -Infinity];
  tris.forEach((t) => t.p.forEach((p) => p.forEach((v, k) => {
    min[k] = Math.min(min[k] ?? v, v);
    max[k] = Math.max(max[k] ?? v, v);
  })));
  return { x: max[0] - min[0], y: max[1] - min[1], z: max[2] - min[2] };
}

const f = (v: number) => Number(v.toFixed(5)).toString();
const scaled = (tris: Tri[], s: number): Tri[] =>
  s === 1 ? tris : tris.map((t) => ({ ...t, p: t.p.map((p) => p.map((v) => v * s) as Vec) as [Vec, Vec, Vec] }));
const rgbOf = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

export function stlBlob(doc: ThreeDoc, name: string, scale = 1): Blob {
  const tris = scaled(sceneTriangles(doc), scale);
  const body = tris.map((t) => {
    const n = normalOf(t);
    return ` facet normal ${n.map(f).join(" ")}\n  outer loop\n${t.p.map((p) => `   vertex ${p.map(f).join(" ")}`).join("\n")}\n  endloop\n endfacet`;
  }).join("\n");
  return new Blob([`solid ${name.replace(/\s+/g, "_")}\n${body}\nendsolid ${name.replace(/\s+/g, "_")}\n`], { type: "model/stl" });
}

export function objBlob(doc: ThreeDoc, scale = 1): Blob {
  const tris = scaled(sceneTriangles(doc), scale);
  const lines: string[] = ["# tu-hua-ban 3D", "o xiaozhuo"];
  tris.forEach((t) => {
    const flat = normalOf(t);
    t.p.forEach((p, j) => {
      lines.push(`v ${p.map(f).join(" ")} ${rgbOf(t.colors?.[j] ?? t.color).map(f).join(" ")}`);
      lines.push(`vn ${(t.normals?.[j] ?? flat).map(f).join(" ")}`);
    });
  });
  tris.forEach((_, i) => {
    const a = i * 3 + 1;
    lines.push(`f ${a}//${a} ${a + 1}//${a + 1} ${a + 2}//${a + 2}`);
  });
  return new Blob([`${lines.join("\n")}\n`], { type: "model/obj" });
}

export function glbBlob(doc: ThreeDoc, scale = 1): Blob {
  const tris = scaled(sceneTriangles(doc), scale);
  const positions = new Float32Array(tris.length * 9);
  const normals = new Float32Array(tris.length * 9);
  const colors = new Float32Array(tris.length * 9);
  const indices = new Uint32Array(tris.length * 3);
  const min: Vec = [Infinity, Infinity, Infinity];
  const max: Vec = [-Infinity, -Infinity, -Infinity];
  tris.forEach((t, i) => {
    const flat = normalOf(t);
    t.p.forEach((p, j) => {
      positions.set(p, i * 9 + j * 3);
      normals.set(t.normals?.[j] ?? flat, i * 9 + j * 3);
      colors.set(rgbOf(t.colors?.[j] ?? t.color), i * 9 + j * 3);
      p.forEach((v, k) => {
        min[k] = Math.min(min[k] ?? v, v);
        max[k] = Math.max(max[k] ?? v, v);
      });
      indices[i * 3 + j] = i * 3 + j;
    });
  });
  const parts = [positions, normals, colors, indices];
  const views: { buffer: number; byteOffset: number; byteLength: number; target: number }[] = [];
  let offset = 0;
  parts.forEach((part, i) => {
    views.push({ buffer: 0, byteOffset: offset, byteLength: part.byteLength, target: i === 3 ? 34963 : 34962 });
    offset += part.byteLength;
  });
  const bin = new Uint8Array(offset);
  parts.forEach((part, i) => bin.set(new Uint8Array(part.buffer), views[i]?.byteOffset ?? 0));
  const count = tris.length * 3;
  const json = {
    asset: { version: "2.0", generator: "tu-hua-ban" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "drawing" }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.85 }, doubleSided: true }],
    accessors: [
      { bufferView: 0, componentType: 5126, count, type: "VEC3", min: tris.length ? min : [0, 0, 0], max: tris.length ? max : [0, 0, 0] },
      { bufferView: 1, componentType: 5126, count, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count, type: "VEC3" },
      { bufferView: 3, componentType: 5125, count, type: "SCALAR" },
    ],
    bufferViews: views,
    buffers: [{ byteLength: bin.length }],
  };
  const enc = new TextEncoder();
  let jsonBytes = enc.encode(JSON.stringify(json));
  while (jsonBytes.length % 4) jsonBytes = new Uint8Array([...jsonBytes, 0x20]);
  let binBytes = bin;
  while (binBytes.length % 4) binBytes = new Uint8Array([...binBytes, 0]);
  const header = new DataView(new ArrayBuffer(12));
  header.setUint32(0, 0x46546c67, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, 12 + 8 + jsonBytes.length + 8 + binBytes.length, true);
  const chunk = (len: number, type: number) => {
    const v = new DataView(new ArrayBuffer(8));
    v.setUint32(0, len, true);
    v.setUint32(4, type, true);
    return new Uint8Array(v.buffer);
  };
  return new Blob([
    new Uint8Array(header.buffer), chunk(jsonBytes.length, 0x4e4f534a), jsonBytes,
    chunk(binBytes.length, 0x004e4942), binBytes,
  ] as BlobPart[], { type: "model/gltf-binary" });
}

// ---- 3MF: a zip of XML, with the block colours as base materials ----
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  bytes.forEach((b) => { c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8); });
  return (c ^ 0xffffffff) >>> 0;
}
function zipStore(files: { name: string; text: string }[]): Blob {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  files.forEach(({ name, text }) => {
    const nameBytes = enc.encode(name);
    const data = enc.encode(text);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, data);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0x0800, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, data.length, true);
    dir.setUint32(24, data.length, true);
    dir.setUint16(28, nameBytes.length, true);
    dir.setUint32(42, offset, true);
    central.push(new Uint8Array(dir.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  });
  const centralSize = central.reduce((a, c) => a + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)] as BlobPart[], { type: "model/3mf" });
}

const xmlEscape = (s: string) => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c] ?? c));

export function threemfBlob(doc: ThreeDoc, name: string, scaleMm = 1): Blob {
  const tris = scaled(sceneTriangles(doc), scaleMm);
  const palette: string[] = [];
  const paletteAt = new Map<string, number>();
  const vertices: string[] = [];
  const triangles: string[] = [];
  tris.forEach((t, i) => {
    if (!paletteAt.has(t.color)) {
      paletteAt.set(t.color, palette.length);
      palette.push(t.color);
    }
    t.p.forEach((p) => vertices.push(`<vertex x="${f(p[0])}" y="${f(p[1])}" z="${f(p[2])}"/>`));
    triangles.push(`<triangle v1="${i * 3}" v2="${i * 3 + 1}" v3="${i * 3 + 2}" pid="1" p1="${paletteAt.get(t.color) ?? 0}"/>`);
  });
  const model = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<model unit="millimeter" xml:lang="zh-CN" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
    `<metadata name="Title">${xmlEscape(name)}</metadata><metadata name="Application">tu-hua-ban</metadata>`,
    '<resources>',
    `<basematerials id="1">${palette.map((c) => `<base name="${c}" displaycolor="${c.toUpperCase()}FF"/>`).join("")}</basematerials>`,
    `<object id="2" type="model" name="${xmlEscape(name)}"><mesh><vertices>${vertices.join("")}</vertices><triangles>${triangles.join("")}</triangles></mesh></object>`,
    '</resources><build><item objectid="2"/></build></model>',
  ].join("\n");
  return zipStore([
    { name: "[Content_Types].xml", text: '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>' },
    { name: "_rels/.rels", text: '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>' },
    { name: "3D/3dmodel.model", text: model },
  ]);
}
