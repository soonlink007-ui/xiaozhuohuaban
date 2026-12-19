// 16x16 pixel faces for the 像素3D blocks, painted here pixel by pixel in the
// Minecraft manner (nearest-neighbour, no smoothing) rather than taken from
// the game: grass with its jagged edge, bark, planks, brick courses, glass.
import type { BlockId } from "./threeScene";

type Face = "top" | "side" | "bottom";

/** Small deterministic noise, so every block of a kind matches its neighbours. */
function noise(seed: number, x: number, y: number): number {
  let n = (seed * 374761393 + x * 668265263 + y * 1274126177) >>> 0;
  n = ((n ^ (n >> 13)) * 1274126177) >>> 0;
  return ((n ^ (n >> 16)) >>> 0) / 4294967295;
}
const pick = (seed: number, x: number, y: number, colours: string[]) =>
  colours[Math.min(colours.length - 1, Math.floor(noise(seed, x, y) * colours.length))] as string;

const GRASS = ["#5d9c3a", "#67a843", "#548f34", "#6fb34a", "#4f8731"];
const DIRT = ["#79553a", "#866043", "#6d4c33", "#8f6a4a", "#5f422c"];
const STONE = ["#7d7d7d", "#858585", "#737373", "#8c8c8c", "#6a6a6a"];
const SAND = ["#dcd29b", "#e4dba8", "#d3c78e", "#cabd82"];
const LEAVES = ["#3d6b22", "#35601d", "#477a28", "#2c5218", "#51852e"];
const SNOW = ["#f2f7f7", "#e8f0f0", "#ffffff", "#dfe9ea"];

function pixelAt(block: BlockId, face: Face, x: number, y: number): string | null {
  switch (block) {
    case "grass": {
      if (face === "top") return noise(11, x, y) > 0.92 ? "#7cc255" : pick(1, x, y, GRASS);
      if (face === "bottom") return pick(2, x, y, DIRT);
      const edge = 3 + Math.floor(noise(3, x, 0) * 3);
      return y < edge ? pick(1, x, y, GRASS) : pick(2, x, y, DIRT);
    }
    case "dirt":
      return noise(12, x, y) > 0.93 ? "#9a7855" : pick(2, x, y, DIRT);
    case "stone":
      return (x + y * 3) % 11 === 0 ? "#5e5e5e" : pick(4, x, y, STONE);
    case "log": {
      if (face !== "side") {
        const ring = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
        if (ring > 7) return pick(5, x, y, ["#5a4630", "#4e3c28"]);
        return Math.floor(ring) % 2 ? "#b08d55" : "#8a6c40";
      }
      return x % 4 === 0 ? "#4e3c28" : pick(5, Math.floor(x / 2), y, ["#6b5436", "#63502f", "#75603d", "#5a4630"]);
    }
    case "planks": {
      if (y % 4 === 3) return "#7d6238";
      if ((x + Math.floor(y / 4) * 8) % 16 === 15) return "#7d6238";
      return pick(6, x, Math.floor(y / 2), ["#b08d55", "#ba975e", "#a4834d", "#c09f68"]);
    }
    case "leaves":
      return noise(7, x, y) > 0.9 ? "#1f3d10" : pick(7, x, y, LEAVES);
    case "sand":
      return pick(8, x, y, SAND);
    case "brick": {
      const row = Math.floor(y / 4);
      if (y % 4 === 3 || (x + (row % 2) * 4) % 8 === 7) return "#b8a89c";
      return pick(9, Math.floor(x / 2), y, ["#96604f", "#a06a56", "#8a5546", "#a8735f"]);
    }
    case "glass": {
      if (x === 0 || y === 0 || x === 15 || y === 15) return "#dff3f5";
      if ((x - y === 6 && y > 2 && y < 8) || (x - y === 9 && y > 1 && y < 5)) return "#ffffff";
      return null;
    }
    case "snow":
      return face === "side" && y > 12 ? pick(2, x, y, DIRT) : pick(10, x, y, SNOW);
    case "gold": {
      if (x === 0 || y === 0 || x === 15 || y === 15) return "#c99a17";
      if (x === 1 || y === 1) return "#ffe27a";
      return pick(13, Math.floor(x / 2), Math.floor(y / 2), ["#f2c531", "#f7d24a", "#e9ba24"]);
    }
    case "diamond": {
      if (x === 0 || y === 0 || x === 15 || y === 15) return "#2ea79c";
      if (x === 1 || y === 1) return "#b8fff6";
      return pick(14, Math.floor(x / 2), Math.floor(y / 2), ["#5fe3d8", "#4fd4c7", "#74eee2"]);
    }
  }
}

const cache = new Map<string, HTMLCanvasElement>();

export function blockFaceCanvas(block: BlockId, face: Face): HTMLCanvasElement {
  const key = `${block}-${face}`;
  const found = cache.get(key);
  if (found) return found;
  const canvas = document.createElement("canvas");
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const colour = pixelAt(block, face, x, y);
        if (!colour) continue;
        ctx.fillStyle = colour;
        ctx.fillRect(x, y, 1, 1);
      }
    }
  }
  cache.set(key, canvas);
  return canvas;
}

/** A slightly grainy white face, tinted by the chosen colour, so plain-colour
 *  blocks sit happily next to the textured ones. */
export function plainFaceCanvas(): HTMLCanvasElement {
  const found = cache.get("plain");
  if (found) return found;
  const canvas = document.createElement("canvas");
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const v = 226 + Math.floor(noise(21, x, y) * 30);
        ctx.fillStyle = x === 0 || y === 0 || x === 15 || y === 15 ? "#c9c9c9" : `rgb(${v},${v},${v})`;
        ctx.fillRect(x, y, 1, 1);
      }
    }
  }
  cache.set("plain", canvas);
  return canvas;
}

const thumbs = new Map<string, string>();
/** The hotbar picture of a block: its pixel side, big and sharp. */
export function blockThumb(block: BlockId): string {
  const found = thumbs.get(block);
  if (found) return found;
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(blockFaceCanvas(block, "side"), 0, 0, 32, 32);
  }
  const url = canvas.toDataURL();
  thumbs.set(block, url);
  return url;
}
