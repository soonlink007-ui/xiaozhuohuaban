// A ready-made 方块世界 scene for 像素3D, built block by block in code:
// a castle with towers and banners between two snowy peaks, a waterfall
// feeding a river with a plank bridge, the familiar blocky people,
// monsters and animals standing apart, plus the usual items, trees and a
// small farm. No game assets anywhere — castle walls and mountains are
// hollow shells and the grass plane is the board's own, so the whole scene
// stays around two thousand blocks, well inside the 6000 cap, and a phone
// draws it as a handful of instanced meshes without stuttering.
//
// Grid: x/z -16..15, y 0..31 up, front of the scene toward +z (the camera
// the board opens with looks from +x/+z), so faces are painted on +z.

export type SceneBlockId =
  | "grass" | "dirt" | "stone" | "log" | "planks" | "leaves"
  | "sand" | "brick" | "glass" | "snow" | "gold" | "diamond";
export type SceneVoxel = { x: number; y: number; z: number; color: string; block?: SceneBlockId };

/** Flat colours of the textured blocks, matching the client's palette. */
const BLOCK_COLORS: Record<SceneBlockId, string> = {
  grass: "#5d9c3a", dirt: "#79553a", stone: "#7d7d7d", log: "#6b5436",
  planks: "#b08d55", leaves: "#3d6b22", sand: "#dcd29b", brick: "#96604f",
  glass: "#cfe8ec", snow: "#f2f7f7", gold: "#f2c531", diamond: "#5fe3d8",
};

export function buildBlockWorldScene(): SceneVoxel[] {
  const cells = new Map<string, SceneVoxel>();
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const inside = (x: number, y: number, z: number) => x >= -16 && x <= 15 && z >= -16 && z <= 15 && y >= 0 && y <= 31;
  const put = (x: number, y: number, z: number, color: string, block?: SceneBlockId) => {
    if (inside(x, y, z)) cells.set(key(x, y, z), { x, y, z, color, ...(block ? { block } : {}) });
  };
  const blk = (x: number, y: number, z: number, block: SceneBlockId) => put(x, y, z, BLOCK_COLORS[block], block);
  const clear = (x: number, y: number, z: number) => cells.delete(key(x, y, z));
  const each = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, fn: (x: number, y: number, z: number) => void) => {
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) fn(x, y, z);
  };
  const boxC = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, color: string) =>
    each(x0, x1, y0, y1, z0, z1, (x, y, z) => put(x, y, z, color));
  const boxB = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, block: SceneBlockId) =>
    each(x0, x1, y0, y1, z0, z1, (x, y, z) => blk(x, y, z, block));
  /** Hollow perimeter walls — the inside never shows, so it never costs blocks. */
  const walls = (x0: number, x1: number, z0: number, z1: number, y0: number, y1: number, block: SceneBlockId) => {
    each(x0, x1, y0, y1, z0, z1, (x, y, z) => {
      if (x === x0 || x === x1 || z === z0 || z === z1) blk(x, y, z, block);
    });
  };
  const battlements = (x0: number, x1: number, z0: number, z1: number, y: number, block: SceneBlockId) => {
    each(x0, x1, y, y, z0, z1, (x, _y, z) => {
      if ((x === x0 || x === x1 || z === z0 || z === z1) && (x + z) % 2 === 0) blk(x, y, z, block);
    });
  };
  /** Stepped pyramid roof over an even footprint, shrinking a block a side. */
  const roof = (x0: number, x1: number, z0: number, z1: number, y: number, color: string) => {
    let [a, b, c, d, level] = [x0, x1, z0, z1, y];
    while (a <= b && c <= d) {
      boxC(a, b, level, level, c, d, color);
      a++; b--; c++; d--; level++;
    }
    return level - 1;
  };
  // Deterministic speckle, so stone and water are not dead flat.
  const hash = (x: number, y: number, z: number) => Math.abs((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) % 100;

  // ---- 山: two snowy peaks at the back corners, hollow stepped shells ----
  const mountain = (cx: number, cz: number, baseR: number, height: number) => {
    for (let y = 0; y <= height; y++) {
      const r = Math.max(0, Math.round(baseR * (1 - y / (height + 1.5))));
      for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
        const edge = Math.max(Math.abs(dx), Math.abs(dz)) === r;
        const cutCorner = Math.abs(dx) + Math.abs(dz) > r + Math.floor(r / 2) + 1;
        if ((!edge && r > 1) || cutCorner) continue;
        const [x, z] = [cx + dx, cz + dz];
        if (y >= height - 2) blk(x, y, z, "snow");
        else if (y <= 2 && hash(x, y, z) < 38) blk(x, y, z, "grass");
        else if (hash(x, y, z) < 7) blk(x, y, z, "dirt");
        else blk(x, y, z, "stone");
      }
    }
    blk(cx, height + 1, cz, "snow");
  };
  mountain(-13, -13, 5, 17);
  mountain(12, -13, 5, 19);
  mountain(6, -16, 4, 12);
  // Ore showing in the rock, and a mine mouth in the left peak.
  blk(-12, 3, -9, "diamond"); blk(-12, 2, -9, "diamond"); blk(11, 2, -9, "gold"); blk(15, 5, -11, "gold");
  boxC(-15, -14, 0, 2, -8, -8, "#241a12");
  boxB(-16, -16, 0, 3, -8, -8, "log"); boxB(-13, -13, 0, 3, -8, -8, "log"); boxB(-16, -13, 3, 3, -8, -8, "planks");
  put(-14, 4, -8, "#ffd34d"); // lamp over the mine

  // ---- 城堡: keep, two front towers, gate wall, tall centre tower ----
  const ROOF = "#31517d";
  walls(-6, 5, -14, -9, 0, 8, "stone");                 // keep
  battlements(-6, 5, -14, -9, 9, "stone");
  boxB(-6, 5, 4, 4, -9, -9, "brick");                   // brick band across the front
  [-4, -1, 2].forEach((x) => { blk(x, 6, -9, "glass"); blk(x, 7, -9, "glass"); });
  blk(-5, 2, -9, "glass"); blk(4, 2, -9, "glass");
  // Centre tower and its flag.
  walls(-2, 1, -13, -10, 9, 14, "stone");
  blk(-1, 12, -10, "glass"); blk(0, 12, -10, "glass"); blk(-1, 13, -10, "glass"); blk(0, 13, -10, "glass");
  boxB(-2, 1, 10, 10, -10, -10, "brick");
  roof(-3, 2, -14, -9, 15, ROOF);
  blk(0, 18, -11, "gold");
  boxC(0, 0, 19, 21, -11, -11, "#3a2c1c");
  boxC(1, 3, 21, 21, -11, -11, "#c62f2f"); boxC(1, 2, 20, 20, -11, -11, "#c62f2f");
  // Front towers.
  ([[-11, -8], [7, 10]] as [number, number][]).forEach(([x0, x1]) => {
    walls(x0, x1, -10, -7, 0, 11, "stone");
    boxB(x0, x1, 5, 5, -7, -7, "brick");
    const mid = Math.floor((x0 + x1) / 2);
    blk(mid, 8, -7, "glass"); blk(mid, 9, -7, "glass"); blk(mid, 2, -7, "glass");
    roof(x0 - 1, x1 + 1, -11, -6, 12, ROOF);
    blk(mid, 15, -8, "gold");
  });
  // Gate wall between the towers, arch left open, banners either side.
  boxB(-7, 6, 0, 5, -7, -7, "stone");
  each(-2, 1, 0, 3, -7, -7, clear);
  boxB(-3, 2, 4, 4, -7, -7, "log");                     // gate beam
  blk(-3, 0, -7, "log"); blk(2, 0, -7, "log"); boxB(-3, -3, 1, 3, -7, -7, "log"); boxB(2, 2, 1, 3, -7, -7, "log");
  for (let x = -7; x <= 6; x++) if (x % 2 === 0) blk(x, 6, -7, "stone");
  boxC(-5, -5, 2, 5, -6, -6, "#c62f2f"); put(-5, 4, -6, "#f2c531");
  boxC(4, 4, 2, 5, -6, -6, "#31517d"); put(4, 4, -6, "#f2f7f7");
  put(-3, 5, -6, "#ffd34d"); put(2, 5, -6, "#ffd34d");  // gate lamps
  // Curtain walls running out to the peaks.
  boxB(11, 13, 0, 3, -7, -7, "stone"); // left side runs into the peak and its mine
  for (let x = -15; x <= 14; x++) if ((x < -11 || x > 10) && x % 2 === 0) blk(x, 4, -7, "stone");

  // ---- 水: waterfall off the right peak, stream, river, bridge, path ----
  boxC(14, 14, 0, 11, -9, -9, "#3a7de0");
  boxC(15, 15, 0, 8, -9, -9, "#5aa2e8");
  boxC(13, 15, 0, 0, -8, -8, "#7db9ef");                // splash pool
  const water = (x: number, z: number) => put(x, 0, z, hash(x, 0, z) < 16 ? "#5aa2e8" : "#2f6fd6");
  each(14, 15, 0, 0, -7, 5, (x, _y, z) => water(x, z)); // stream down to the river
  each(-16, 15, 0, 0, 6, 8, (x, _y, z) => water(x, z)); // river
  boxB(-16, 15, 0, 0, 5, 5, "sand"); boxB(-16, 15, 0, 0, 9, 9, "sand");
  boxB(-1, 0, 0, 0, -6, 4, "dirt");                     // path from the gate
  boxB(-1, 0, 0, 0, 10, 15, "dirt");
  boxB(-2, 1, 1, 1, 5, 9, "planks");                    // bridge deck
  [5, 7, 9].forEach((z) => { blk(-2, 2, z, "log"); blk(1, 2, z, "log"); });
  boxB(-2, -2, 3, 3, 5, 9, "log"); boxB(1, 1, 3, 3, 5, 9, "log");
  // Lampposts along the path.
  ([[-3, -2], [2, -2], [-3, 15], [2, 15]] as [number, number][]).forEach(([x, z]) => {
    boxB(x, x, 0, 2, z, z, "log"); put(x, 3, z, "#ffd34d"); blk(x, 4, z, "log");
  });

  // ---- 树和花 ----
  const tree = (cx: number, cz: number, tall = 0) => {
    boxB(cx, cx, 0, 3 + tall, cz, cz, "log");
    boxB(cx - 2, cx + 2, 4 + tall, 4 + tall, cz - 2, cz + 2, "leaves");
    boxB(cx - 1, cx + 1, 5 + tall, 6 + tall, cz - 1, cz + 1, "leaves");
    blk(cx, 7 + tall, cz, "leaves");
    ([[cx - 2, cz - 2], [cx + 2, cz - 2], [cx - 2, cz + 2], [cx + 2, cz + 2]] as [number, number][])
      .forEach(([x, z]) => clear(x, 4 + tall, z));
  };
  tree(-15, -3, 1); tree(-15, 14); tree(12, -4); tree(-10, -5);
  ([[-7, 4, "#e84a6f"], [-4, 3, "#ffd34d"], [5, 4, "#e84a6f"], [9, 3, "#ffffff"], [-10, 11, "#ffd34d"],
    [7, 11, "#e84a6f"], [-6, 14, "#ffffff"], [12, 4, "#ffd34d"]] as [number, number, string][])
    .forEach(([x, z, c]) => { put(x, 0, z, "#3d6b22"); put(x, 1, z, c); });

  // ---- 人物和怪物: chibi proportions so the faces read on a phone ----
  // 7 tall: legs 2, torso 2, head 3 wide and 3 tall, face on the +z layer.
  type Palette = { skin: string; hair: string; shirt: string; pants: string; shoes: string; eye: string; mouth: string };
  const humanoid = (cx: number, z: number, p: Palette, opts: { armsForward?: boolean; bald?: boolean } = {}) => {
    const f = z + 1; // front layer
    [-1, 1].forEach((d) => {
      boxC(cx + d, cx + d, 0, 0, z, f, p.shoes);
      boxC(cx + d, cx + d, 1, 1, z, f, p.pants);
    });
    boxC(cx - 1, cx + 1, 2, 3, z, f, p.shirt);
    if (opts.armsForward) {
      [-1, 1].forEach((d) => boxC(cx + d, cx + d, 3, 3, f + 1, f + 2, p.skin));
    } else {
      [-2, 2].forEach((d) => { put(cx + d, 3, z, p.shirt); put(cx + d, 2, z, p.skin); });
    }
    boxC(cx - 1, cx + 1, 4, 6, z, f, p.skin);
    if (!opts.bald) {
      boxC(cx - 1, cx + 1, 6, 6, z, f, p.hair);          // hair cap
      boxC(cx - 1, cx + 1, 4, 5, z, z, p.hair);          // and down the back
    }
    put(cx - 1, 5, f, p.eye); put(cx + 1, 5, f, p.eye);
    put(cx, 4, f, p.mouth);
    return f;
  };
  // 史蒂夫 in front of the gate, diamond sword up.
  humanoid(0, 0, { skin: "#c98e64", hair: "#3a2614", shirt: "#1b9a9a", pants: "#3b4fa0", shoes: "#5a5a5a", eye: "#2a1a5e", mouth: "#7a4a34" });
  put(3, 2, 1, "#6b5436"); put(3, 3, 1, "#f2c531"); boxC(3, 3, 4, 6, 1, 1, "#5fe3d8");
  // 僵尸, arms out in front.
  humanoid(-6, 0, { skin: "#4d7a3a", hair: "#2c4423", shirt: "#166b6b", pants: "#2c3a7a", shoes: "#3a3a3a", eye: "#101408", mouth: "#24331c" }, { armsForward: true });
  // 骷髅 with ribs and a bow.
  const skF = humanoid(6, 0, { skin: "#d8d8d0", hair: "#d8d8d0", shirt: "#c9c9c0", pants: "#c9c9c0", shoes: "#b8b8ae", eye: "#141414", mouth: "#141414" }, { bald: true });
  boxC(5, 7, 3, 3, skF, skF, "#8a8a80"); put(6, 3, skF, "#d8d8d0");   // rib gaps
  boxC(9, 9, 2, 4, 1, 1, "#7a5a34"); put(8, 5, 1, "#7a5a34"); put(8, 1, 1, "#7a5a34");
  boxC(8, 8, 2, 4, 1, 1, "#f0f0e8");                                 // bowstring
  // 苦力怕: tall green body, four feet, the famous frown.
  {
    const [cx, z] = [-12, 0]; const f = z + 1;
    [-1, 1].forEach((d) => { put(cx + d, 0, z - 1, "#2f5c22"); put(cx + d, 0, f, "#2f5c22"); });
    boxC(cx - 1, cx + 1, 1, 3, z, f, "#4d9a38");
    each(cx - 1, cx + 1, 1, 3, z, f, (x, y, zz) => { if (hash(x, y, zz) < 30) put(x, y, zz, "#3d7a2c"); });
    boxC(cx - 1, cx + 1, 4, 6, z, f, "#55a83f");
    each(cx - 1, cx + 1, 4, 6, z, z, (x, y, zz) => { if (hash(x, y, zz) < 30) put(x, y, zz, "#3d7a2c"); });
    put(cx - 1, 6, f, "#101408"); put(cx + 1, 6, f, "#101408");      // eyes
    put(cx, 5, f, "#101408");                                        // nose
    boxC(cx - 1, cx + 1, 4, 4, f, f, "#101408"); put(cx, 4, f, "#55a83f"); // frown
  }
  // 末影人: tall and black, purple eyes, holding a grass block.
  {
    const [cx, z] = [12, 0]; const f = z + 1;
    [-1, 1].forEach((d) => boxC(cx + d, cx + d, 0, 2, z, z, "#17131c"));
    boxC(cx - 1, cx + 1, 3, 5, z, f, "#1d1824");
    [-2, 2].forEach((d) => boxC(cx + d, cx + d, 2, 5, z, z, "#17131c"));
    boxC(cx - 1, cx + 1, 6, 8, z, f, "#1d1824");
    put(cx - 1, 7, f, "#c44dff"); put(cx + 1, 7, f, "#c44dff");
    blk(cx, 3, f + 1, "grass");
  }
  // 村民 by the animals, brown robe and the long nose.
  {
    const f = humanoid(-13, 11, { skin: "#c98e64", hair: "#3a2614", shirt: "#6b4a2c", pants: "#5a3d24", shoes: "#3a2c1c", eye: "#1f6b3a", mouth: "#7a4a34" }, { bald: true });
    boxC(-14, -12, 6, 6, f, f, "#3a2614");               // unibrow band
    boxC(-13, -13, 4, 5, f + 1, f + 1, "#b57a52");       // nose
    put(-13, 3, f, "#f2c531");                           // belt buckle
  }

  // ---- 动物, facing the camera across the river ----
  const animal = (cx: number, z: number, body: string, leg: string) => {
    [-1, 1].forEach((d) => { put(cx + d, 0, z - 2, leg); put(cx + d, 0, z + 1, leg); });
    boxC(cx - 1, cx + 1, 1, 3, z - 2, z + 1, body);
    return z + 1; // face layer
  };
  { // 猪
    const f = animal(-7, 12, "#f0a8b8", "#d98a9c");
    put(-8, 3, f, "#241418"); put(-6, 3, f, "#241418");
    put(-7, 2, f + 1, "#e88aa0");                        // snout
    put(-8, 4, f, "#e88aa0"); put(-6, 4, f, "#e88aa0");  // ears
    put(-7, 3, 9, "#e88aa0");                            // tail
  }
  { // 羊: white wool, dark face
    const f = animal(-3, 12, "#f2f0ea", "#4a4038");
    boxC(-4, -2, 4, 4, 10, 12, "#f7f5ef");               // woolly top
    boxC(-3, -3, 1, 3, f, f, "#5a4a3e");
    put(-3, 3, f, "#2c241e");
    put(-4, 2, f, "#5a4a3e"); put(-2, 2, f, "#5a4a3e");  // ears out
  }
  { // 牛: patches, horns, pink muzzle
    const f = animal(4, 12, "#6b4a34", "#4a3222");
    each(3, 5, 1, 3, 10, 12, (x, y, z) => { if (hash(x, y, z) < 34) put(x, y, z, "#f0ece4"); });
    put(3, 3, f, "#1c1410"); put(5, 3, f, "#1c1410");
    boxC(3, 5, 1, 1, f, f, "#e0a0a8");
    put(3, 4, f, "#c9c2b4"); put(5, 4, f, "#c9c2b4");    // horns
    put(4, 2, 9, "#4a3222");                             // tail
  }
  { // 鸡
    const [cx, z] = [8, 12];
    put(cx, 0, z, "#f2c531");
    boxC(cx - 1, cx + 1, 1, 2, z - 1, z + 1, "#f7f5ef");
    boxC(cx, cx, 3, 4, z + 1, z + 1, "#f7f5ef");
    put(cx, 5, z + 1, "#c62f2f");                        // comb
    put(cx, 3, z + 2, "#f28c28");                        // beak
    put(cx - 1, 2, z - 1, "#e4e0d4"); put(cx + 1, 2, z - 1, "#e4e0d4");
  }

  // ---- 物品: chest, crafting table, furnace, TNT, bed, farm ----
  boxC(-4, -3, 0, 1, -4, -4, "#8a6428"); boxC(-4, -3, 1, 1, -4, -4, "#a87c34"); put(-3, 1, -4, "#f2c531"); // chest + latch
  boxB(3, 4, 0, 1, -4, -4, "planks"); put(3, 1, -4, "#5a4630");                    // crafting table
  boxB(6, 7, 0, 1, -4, -4, "stone"); put(6, 0, -4, "#241a12"); put(7, 0, -4, "#f28c28");                      // furnace, lit
  boxC(-15, -14, 0, 1, 3, 4, "#c62f2f"); boxC(-15, -14, 1, 1, 4, 4, "#f0ece4"); put(-14, 2, 3, "#241a12");    // TNT
  boxC(-9, -8, 0, 0, -4, -2, "#c62f2f"); boxC(-9, -8, 0, 0, -4, -4, "#f7f5ef");                               // bed
  blk(9, 0, -4, "diamond"); blk(10, 0, -4, "gold"); blk(9, 1, -4, "gold");                                   // treasure blocks
  boxB(-15, -15, 0, 2, 6, 6, "log"); put(-15, 3, 6, "#ffd34d");                                              // torch by the river
  // Farm rows, pumpkins and hay on the front right.
  each(11, 15, 0, 0, 11, 14, (x, _y, z) => blk(x, 0, z, "dirt"));
  each(11, 15, 1, 1, 11, 13, (x, _y, z) => { if (z !== 12) put(x, 1, z, hash(x, 1, z) < 30 ? "#e8c84a" : "#6fa83a"); });
  boxC(11, 11, 1, 1, 14, 14, "#e07a1e"); boxC(13, 13, 1, 1, 14, 14, "#e07a1e"); put(11, 2, 14, "#3d6b22"); put(13, 2, 14, "#3d6b22");
  boxC(15, 15, 1, 2, 14, 14, "#e8c84a");                                                                     // hay bale
  [10, 12, 14].forEach((z) => blk(10, 0, z, "log")); boxB(10, 10, 1, 1, 10, 14, "planks");                    // fence

  return [...cells.values()];
}
