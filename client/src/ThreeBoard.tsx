import { useEffect, useRef, useState, type MutableRefObject } from "react";
import * as THREE from "three";
import { uid } from "./drawing";
import {
MAX_VOXELS, blockColor, meshNormals, placedModelMesh, shownView, threeBounds,
type BlockId, type MeshData, type ThreeDoc, type Voxel,
} from "./threeScene";
import { blockFaceCanvas, plainFaceCanvas } from "./voxelBlocks";

export type ThreeTool = "rotate" | "pan" | "voxel" | "select" | "erase" | "paint" | "line" | "object";
export type ThreeCell = { x: number; y: number; z: number };
/** What 选取 has picked on this screen: blocks in 像素3D, objects in 3D.
 *  Selection itself is editing state, never project content; only the
 *  operation chosen afterwards (换颜色 / 删除 / 移动) commits anything. */
export type ThreeSelection =
  | { kind: "voxels"; cells: ThreeCell[] }
  | { kind: "objects"; ids: string[] };
/** This screen's own camera, never part of the scene: orbit, distance,
 *  and the point being looked at (平移 drags that point, so a castle that
 *  fits a monitor can be pulled piece by piece across a phone). */
export type BoardCamera = { yaw: number; pitch: number; distance: number; tx: number; ty: number; tz: number };
/** What the hotbar has picked: a textured block, or the chosen colour. */
export type BlockChoice = BlockId | "color";

type Props = {
  doc: ThreeDoc;
  tool: ThreeTool;
  color: string;
  block: BlockChoice;
  symmetry: boolean;
  lineHeight: number;
  selectedId: string | null;
  selection: ThreeSelection | null;
  selectionMultiple: boolean;
  selectionMoving: boolean;
  resetSignal: number;
  viewSignal: number;
  screenshotRef: MutableRefObject<(() => string) | null>;
  cameraRef: MutableRefObject<BoardCamera>;
  onCameraChange: () => void;
  onSelect: (id: string | null) => void;
  onSelectionChange: (selection: ThreeSelection | null) => void;
  onSelectionMovingChange: (moving: boolean) => void;
  onCommit: (doc: ThreeDoc) => void;
  onNotice: (text: string) => void;
  onCoordinate: (point: { x: number; y: number; z: number }) => void;
};

const HOME: BoardCamera = { yaw: 0.75, pitch: 0.58, distance: 34, tx: 0, ty: 3, tz: 0 };

export function ThreeBoard(props: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const cameraRef = props.cameraRef;
  const lastResetRef = useRef(props.resetSignal);
  const renderRef = useRef<() => void>(() => undefined);
  const rebuildRef = useRef<() => void>(() => undefined);
  const selectionRef = useRef<() => void>(() => undefined);
  const [error, setError] = useState("");

  useEffect(() => {
    if (lastResetRef.current === props.resetSignal) return;
    lastResetRef.current = props.resetSignal;
    // A tall phone sees far less width than a desktop, so stand further back
    // or a head-sized model fills the frame and spills out of it.
    const host = hostRef.current;
    const aspect = host && host.clientHeight ? host.clientWidth / host.clientHeight : 1;
    const room = props.doc.space;
    const longest = Math.max(room.width, room.depth, room.height);
    cameraRef.current = {
      ...HOME,
      distance: Math.min(220, Math.max(HOME.distance, longest * (aspect < 0.8 ? 1.75 : aspect < 1.2 ? 1.4 : 1.1))),
    };
    renderRef.current();
    props.onCameraChange();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.resetSignal]);

  useEffect(() => {
    rebuildRef.current();
  }, [props.doc, props.selectedId]);

  // The camera was moved from outside (this device's kept view coming
  // back from the server): just redraw where it now points.
  useEffect(() => {
    renderRef.current();
  }, [props.viewSignal]);

  useEffect(() => {
    selectionRef.current();
  }, [props.tool, props.selection, props.selectionMoving]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    } catch {
      setError("这个手机浏览器打不开 3D，涂画和像素2D还能照常画。");
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.display = "block";
    renderer.domElement.style.touchAction = "none";
    renderer.domElement.setAttribute("role", "application");
    renderer.domElement.setAttribute("aria-label", "3D 画布，手指拖动旋转，平移工具拖动画面，双指缩放和平移，点格子放方块，选取工具单选或多选方块和物体，选好后再换颜色、删除或拖动移动");
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#8ec9e8");
    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 700);
    scene.add(new THREE.HemisphereLight("#ffffff", "#7d8b6a", 1.35));
    const sun = new THREE.DirectionalLight("#ffffff", 1.9);
    sun.position.set(14, 24, 10);
    scene.add(sun);
    const fill = new THREE.DirectionalLight("#cfe4ff", 0.5);
    fill.position.set(-12, 8, -14);
    scene.add(fill);

    const texture = (canvas: HTMLCanvasElement) => {
      const t = new THREE.CanvasTexture(canvas);
      t.magFilter = THREE.NearestFilter;
      t.minFilter = THREE.NearestFilter;
      t.colorSpace = THREE.SRGBColorSpace;
      t.generateMipmaps = false;
      return t;
    };
    // 像素3D stands on grass under a sky with square clouds; the smooth and
    // model views get a plain studio floor so the item itself is the subject.
    const grassTexture = texture(blockFaceCanvas("grass", "top"));
    grassTexture.wrapS = THREE.RepeatWrapping;
    grassTexture.wrapT = THREE.RepeatWrapping;
    grassTexture.repeat.set(32, 32);
    const grass = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshLambertMaterial({ map: grassTexture }),
    );
    grass.rotation.x = -Math.PI / 2;
    grass.position.y = -0.01;
    scene.add(grass);
    const clouds = new THREE.Group();
    const cloudMaterial = new THREE.MeshLambertMaterial({ color: "#ffffff", transparent: true, opacity: 0.92 });
    [[-22, 25, -18, 10, 4], [14, 27, -24, 13, 5], [26, 24, 10, 8, 3], [-14, 28, 20, 11, 4]].forEach(
      ([x, y, z, w, d]) => {
        const cloud = new THREE.Mesh(new THREE.BoxGeometry(w, 0.7, d), cloudMaterial);
        cloud.position.set(x as number, y as number, z as number);
        clouds.add(cloud);
      },
    );
    scene.add(clouds);
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshLambertMaterial({ color: "#eef3f8" }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.02;
    scene.add(floor);
    // The studio grid is rebuilt only when the room itself changes, one
    // line per block, so an expanded floor never becomes giant squares.
    const grid = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0xb8c7d8, transparent: true, opacity: 0.85 }),
    );
    grid.position.y = 0.005;
    scene.add(grid);
    let gridKey = "";
    const dynamic = new THREE.Group();
    scene.add(dynamic);
    let voxelMeshes: { mesh: THREE.InstancedMesh; at: number[] }[] = [];
    let objectMeshes: THREE.Mesh[] = [];
    let preview: THREE.Line | null = null;

    // Block faces are painted once and shared by every block of that kind.
    const blockGeometry = new THREE.BoxGeometry(1, 1, 1);
    const shared = new Set<unknown>([blockGeometry]);
    const materials = new Map<string, THREE.Material | THREE.Material[]>();
    const blockMaterial = (kind: string) => {
      const found = materials.get(kind);
      if (found) return found;
      let made: THREE.Material | THREE.Material[];
      if (kind === "color") {
        made = new THREE.MeshLambertMaterial({ map: texture(plainFaceCanvas()), color: "#ffffff" });
      } else {
        const block = kind as BlockId;
        const face = (which: "top" | "side" | "bottom") => new THREE.MeshLambertMaterial({
          map: texture(blockFaceCanvas(block, which)),
          ...(block === "glass" ? { transparent: true, side: THREE.DoubleSide, depthWrite: false } : {}),
        });
        const side = face("side");
        made = [side, side, face("top"), face("bottom"), side, side];
      }
      (Array.isArray(made) ? made : [made]).forEach((m) => shared.add(m));
      materials.set(kind, made);
      return made;
    };

    // 选取 is its own mode, and the operation is chosen separately after
    // selecting: one finger taps or drags a rectangle (or, once 移动 is
    // chosen, drags the whole selection), never the camera. 旋转/平移 and
    // two fingers still move the view.
    type Cell = ThreeCell;
    type MoveCandidate =
      | { kind: "voxels"; anchor: Cell; delta: Cell; valid: boolean }
      | { kind: "objects"; anchorId: string; startX: number; startZ: number; dx: number; dz: number; valid: boolean };
    let moveCandidate: MoveCandidate | null = null;
    let moveDragging = false;
    let moveAt = 0;
    let selectionMesh: THREE.InstancedMesh | null = null;
    let ghostMesh: THREE.InstancedMesh | null = null;
    const selectionGeometry = new THREE.BoxGeometry(1.12, 1.12, 1.12);
    const dragRect = document.createElement("div");
    dragRect.style.cssText = "position:absolute;display:none;border:2px solid #ff5a00;background:rgba(255,122,0,0.16);pointer-events:none;z-index:5;border-radius:4px";
    host.appendChild(dragRect);
    const hideDragRect = () => { dragRect.style.display = "none"; };
    const showDragRect = (a: { x: number; y: number }, b: { x: number; y: number }) => {
      const hostRect = host.getBoundingClientRect();
      dragRect.style.display = "block";
      dragRect.style.left = `${Math.min(a.x, b.x) - hostRect.left}px`;
      dragRect.style.top = `${Math.min(a.y, b.y) - hostRect.top}px`;
      dragRect.style.width = `${Math.abs(b.x - a.x)}px`;
      dragRect.style.height = `${Math.abs(b.y - a.y)}px`;
    };

    // On-demand only: nothing redraws while the finger is still.
    const render = () => {
      const c = cameraRef.current;
      camera.position.set(
        c.tx + c.distance * Math.cos(c.pitch) * Math.sin(c.yaw),
        c.ty + c.distance * Math.sin(c.pitch),
        c.tz + c.distance * Math.cos(c.pitch) * Math.cos(c.yaw),
      );
      camera.lookAt(c.tx, c.ty, c.tz);
      renderer.render(scene, camera);
    };
    renderRef.current = render;
    latest.current.screenshotRef.current = () => {
      render();
      return renderer.domElement.toDataURL("image/png");
    };

    const sameCell = (a: Cell, b: Cell) => a.x === b.x && a.y === b.y && a.z === b.z;
    const cellKey = (c: Cell) => `${c.x},${c.y},${c.z}`;
    const syncSelection = () => {
      [selectionMesh, ghostMesh].forEach((mesh) => {
        if (!mesh) return;
        scene.remove(mesh);
        (mesh.material as THREE.Material).dispose();
      });
      selectionMesh = null;
      ghostMesh = null;
      const boxes = (items: { x: number; y: number; z: number; scale: number }[], colour: string, opacity: number, order: number) => {
        if (!items.length) return null;
        const mesh = new THREE.InstancedMesh(
          selectionGeometry,
          new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity, depthTest: false, depthWrite: false }),
          items.length,
        );
        const matrix = new THREE.Matrix4();
        items.forEach((item, i) => {
          matrix.compose(
            new THREE.Vector3(item.x, item.y, item.z),
            new THREE.Quaternion(),
            new THREE.Vector3(item.scale, item.scale, item.scale),
          );
          mesh.setMatrixAt(i, matrix);
        });
        mesh.renderOrder = order;
        scene.add(mesh);
        return mesh;
      };
      const p = latest.current;
      const view = shownView(p.doc);
      if (p.tool === "select" && p.selection?.kind === "voxels" && view === "voxel") {
        const standing = new Set(p.doc.voxels.map(cellKey));
        const cells = p.selection.cells.filter((c) => standing.has(cellKey(c)));
        selectionMesh = boxes(cells.map((c) => ({ x: c.x + 0.5, y: c.y + 0.5, z: c.z + 0.5, scale: 1 })), "#ff7a00", 0.42, 10);
        if (moveDragging && moveCandidate?.kind === "voxels") {
          const d = moveCandidate.delta;
          ghostMesh = boxes(
            cells.map((c) => ({ x: c.x + d.x + 0.5, y: c.y + d.y + 0.5, z: c.z + d.z + 0.5, scale: 1.04 })),
            moveCandidate.valid ? "#ffb000" : "#e23b3b",
            0.5,
            11,
          );
        }
      } else if (p.tool === "select" && p.selection?.kind === "objects" && view !== "voxel") {
        const objects = p.doc.objects.filter((o) => p.selection?.kind === "objects" && p.selection.ids.includes(o.id));
        selectionMesh = boxes(objects.map((o) => ({ x: o.x, y: o.y, z: o.z, scale: 1.65 * o.scale })), "#ff7a00", 0.36, 10);
        if (moveDragging && moveCandidate?.kind === "objects") {
          ghostMesh = boxes(
            objects.map((o) => ({ x: o.x + (moveCandidate as Extract<MoveCandidate, { kind: "objects" }>).dx, y: o.y, z: o.z + (moveCandidate as Extract<MoveCandidate, { kind: "objects" }>).dz, scale: 1.7 * o.scale })),
            moveCandidate.valid ? "#ffb000" : "#e23b3b",
            0.45,
            11,
          );
        }
      }
      render();
    };
    selectionRef.current = () => syncSelection();

    const rebuild = () => {
      const { doc, selectedId } = latest.current;
      const view = shownView(doc);
      const pixelWorld = view === "voxel";
      scene.background = new THREE.Color(pixelWorld ? "#8ec9e8" : "#dfe8f2");
      grass.visible = pixelWorld;
      clouds.visible = pixelWorld;
      floor.visible = !pixelWorld;
      grid.visible = !pixelWorld;
      const bounds = threeBounds(doc.space);
      grass.scale.set(bounds.width, bounds.depth, 1);
      floor.scale.set(bounds.width, bounds.depth, 1);
      grassTexture.repeat.set(bounds.width, bounds.depth);
      clouds.position.y = Math.max(0, bounds.height - 32);
      const nextGridKey = `${bounds.width}x${bounds.depth}`;
      if (gridKey !== nextGridKey) {
        gridKey = nextGridKey;
        const points: number[] = [];
        for (let x = bounds.minX; x <= bounds.maxX; x++) points.push(x, 0, bounds.minZ, x, 0, bounds.maxZ);
        for (let z = bounds.minZ; z <= bounds.maxZ; z++) points.push(bounds.minX, 0, z, bounds.maxX, 0, z);
        grid.geometry.dispose();
        grid.geometry = new THREE.BufferGeometry();
        grid.geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
      }
      dynamic.children.slice().forEach((child) => {
        dynamic.remove(child);
        child.traverse((n) => {
          const mesh = n as THREE.Mesh;
          if (mesh.geometry && !shared.has(mesh.geometry)) mesh.geometry.dispose();
          const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
          (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((m) => { if (!shared.has(m)) m.dispose(); });
        });
      });
      voxelMeshes = [];
      objectMeshes = [];
      if (pixelWorld && doc.voxels.length) {
        const byKind = new Map<string, number[]>();
        doc.voxels.forEach((v, i) => {
          const kind = v.block ?? "color";
          byKind.set(kind, [...(byKind.get(kind) ?? []), i]);
        });
        byKind.forEach((at, kind) => {
          const mesh = new THREE.InstancedMesh(blockGeometry, blockMaterial(kind), at.length);
          const matrix = new THREE.Matrix4();
          at.forEach((voxelAt, i) => {
            const v = doc.voxels[voxelAt] as Voxel;
            matrix.setPosition(v.x + 0.5, v.y + 0.5, v.z + 0.5);
            mesh.setMatrixAt(i, matrix);
            if (kind === "color") mesh.setColorAt(i, new THREE.Color(v.color));
          });
          if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
          voxelMeshes.push({ mesh, at });
          dynamic.add(mesh);
        });
      }
      const addMesh = (data: MeshData, colour: string, roughness: number) => {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.Float32BufferAttribute(data.positions, 3));
        geometry.setAttribute("normal", new THREE.Float32BufferAttribute(meshNormals(data), 3));
        if (data.colors) {
          // Through THREE.Color, not raw hex bytes: the stored colours are
          // sRGB and the buffer is read as linear, so raw bytes came back
          // washed out. Converted, a vertex shows the colour it was given
          // (the material colour stays white so nothing multiplies it dark).
          const cache = new Map<string, THREE.Color>();
          geometry.setAttribute("color", new THREE.Float32BufferAttribute(
            data.colors.flatMap((c) => {
              let made = cache.get(c);
              if (!made) { made = new THREE.Color(c); cache.set(c, made); }
              return [made.r, made.g, made.b];
            }),
            3,
          ));
        }
        geometry.setIndex(data.indices);
        dynamic.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
          color: data.colors ? "#ffffff" : colour,
          vertexColors: Boolean(data.colors),
          roughness,
          metalness: 0.02,
          side: THREE.DoubleSide,
        })));
      };
      if (view === "smooth" && doc.smooth) addMesh(doc.smooth, "#b08d55", 0.5);
      if (view === "model" && doc.model) addMesh(placedModelMesh(doc.model), doc.model.color, 0.38);
      // 联动关着时, 3D 的物体和线条只留在 3D, 像素3D 那边保持不变。
      const sceneItems = view !== "voxel" || doc.syncViews;
      (sceneItems ? doc.objects : []).forEach((o) => {
        const geometry =
          o.type === "box"
            ? new THREE.BoxGeometry(1.2, 1.2, 1.2)
            : o.type === "sphere"
              ? new THREE.SphereGeometry(0.7, 24, 16)
              : new THREE.CylinderGeometry(0.55, 0.55, 1.5, 20);
        const mesh = new THREE.Mesh(
          geometry,
          new THREE.MeshStandardMaterial({
            color: o.color,
            roughness: 0.45,
            emissive: o.id === selectedId ? "#7a2d12" : "#000000",
          }),
        );
        mesh.position.set(o.x, o.y, o.z);
        mesh.scale.setScalar(o.scale);
        mesh.userData.id = o.id;
        objectMeshes.push(mesh);
        dynamic.add(mesh);
      });
      (sceneItems ? doc.lines : []).forEach((l) => {
        const points = l.points.map((p) => new THREE.Vector3(p.x, l.height + 0.08, p.z));
        if (points.length < 2) return;
        const curve = points.length === 2
          ? new THREE.LineCurve3(points[0] as THREE.Vector3, points[1] as THREE.Vector3)
          : new THREE.CatmullRomCurve3(points);
        dynamic.add(new THREE.Mesh(
          new THREE.TubeGeometry(curve, Math.min(64, points.length * 3), 0.08, 6, false),
          new THREE.MeshLambertMaterial({ color: l.color }),
        ));
      });
      syncSelection();
    };
    rebuildRef.current = rebuild;

    const resize = () => {
      const w = Math.max(200, host.clientWidth);
      const h = Math.max(200, host.clientHeight);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      render();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    resize();
    rebuild();

    const raycaster = new THREE.Raycaster();
    const rayAt = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      raycaster.setFromCamera(
        new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1),
        camera,
      );
      return raycaster;
    };
    const groundAt = (clientX: number, clientY: number): THREE.Vector3 | null => {
      const hit = new THREE.Vector3();
      return rayAt(clientX, clientY).ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit) ? hit : null;
    };

    const voxelHits = (clientX: number, clientY: number) =>
      rayAt(clientX, clientY).intersectObjects(voxelMeshes.map((v) => v.mesh), false).flatMap((hit) => {
        if (hit.instanceId === undefined) return [];
        const index = voxelMeshes.find((v) => v.mesh === hit.object)?.at[hit.instanceId];
        const voxel = index === undefined ? undefined : latest.current.doc.voxels[index];
        return voxel && index !== undefined ? [{ hit, index, voxel }] : [];
      });

    let coordinateAt = 0;
    /** The block under the finger/mouse, for the tiny readout at the
     *  bottom left. Raycasting thousands of blocks is throttled while
     *  dragging; a tap itself always reports at once. */
    const reportCoordinate = (clientX: number, clientY: number, force = false) => {
      const now = performance.now();
      if (!force && now - coordinateAt < 90) return;
      coordinateAt = now;
      const p = latest.current;
      const bounds = threeBounds(p.doc.space);
      const voxel = voxelHits(clientX, clientY)[0]?.voxel;
      const ray = rayAt(clientX, clientY);
      if (voxel) {
        p.onCoordinate({ x: voxel.x, y: voxel.y, z: voxel.z });
        return;
      }
      const objectHit = ray.intersectObjects(objectMeshes, false)[0];
      if (objectHit) {
        const at = objectHit.object.position;
        p.onCoordinate({ x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z) });
        return;
      }
      const ground = groundAt(clientX, clientY);
      if (!ground) return;
      const x = Math.floor(ground.x);
      const z = Math.floor(ground.z);
      if (x < bounds.minX || x >= bounds.maxX || z < bounds.minZ || z >= bounds.maxZ) return;
      p.onCoordinate({
        x,
        y: p.tool === "line" ? Math.min(bounds.height, Math.max(0, p.lineHeight)) : 0,
        z,
      });
    };

    const objectHits = (clientX: number, clientY: number) =>
      rayAt(clientX, clientY).intersectObjects(objectMeshes, false).flatMap((hit) => {
        const object = latest.current.doc.objects.find((o) => o.id === String(hit.object.userData.id));
        return object ? [{ hit, object }] : [];
      });

    /** A tap in 选取 only selects. 单选 replaces (empty floor clears);
     *  多选 toggles one element at a time and empty floor changes nothing. */
    const selectAt = (clientX: number, clientY: number) => {
      const p = latest.current;
      if (shownView(p.doc) === "voxel") {
        const hit = voxelHits(clientX, clientY)[0];
        if (!hit) {
          if (!p.selectionMultiple) p.onSelectionChange(null);
          return;
        }
        const cell = { x: hit.voxel.x, y: hit.voxel.y, z: hit.voxel.z };
        p.onCoordinate(cell);
        if (!p.selectionMultiple) {
          p.onSelectionChange({ kind: "voxels", cells: [cell] });
          return;
        }
        const cells = p.selection?.kind === "voxels" ? p.selection.cells : [];
        const next = cells.some((c) => sameCell(c, cell)) ? cells.filter((c) => !sameCell(c, cell)) : [...cells, cell];
        p.onSelectionChange(next.length ? { kind: "voxels", cells: next } : null);
        return;
      }
      const hit = objectHits(clientX, clientY)[0];
      if (!hit) {
        if (!p.selectionMultiple) p.onSelectionChange(null);
        return;
      }
      p.onCoordinate({ x: Math.floor(hit.object.x), y: Math.floor(hit.object.y), z: Math.floor(hit.object.z) });
      if (!p.selectionMultiple) {
        p.onSelectionChange({ kind: "objects", ids: [hit.object.id] });
        return;
      }
      const ids = p.selection?.kind === "objects" ? p.selection.ids : [];
      const next = ids.includes(hit.object.id) ? ids.filter((id) => id !== hit.object.id) : [...ids, hit.object.id];
      p.onSelectionChange(next.length ? { kind: "objects", ids: next } : null);
    };

    /** 多选拖框: every block or object whose centre is in the rectangle
     *  joins the selection, including a whole pile at once. */
    const selectRectangle = (a: { x: number; y: number }, b: { x: number; y: number }) => {
      const p = latest.current;
      render();
      camera.updateMatrixWorld();
      const rect = renderer.domElement.getBoundingClientRect();
      const inside = (point: THREE.Vector3) => {
        const q = point.clone().project(camera);
        if (q.z < -1 || q.z > 1) return false;
        const x = rect.left + ((q.x + 1) / 2) * rect.width;
        const y = rect.top + ((1 - q.y) / 2) * rect.height;
        return x >= Math.min(a.x, b.x) && x <= Math.max(a.x, b.x)
          && y >= Math.min(a.y, b.y) && y <= Math.max(a.y, b.y);
      };
      if (shownView(p.doc) === "voxel") {
        const found = p.doc.voxels
          .filter((v) => inside(new THREE.Vector3(v.x + 0.5, v.y + 0.5, v.z + 0.5)))
          .map((v) => ({ x: v.x, y: v.y, z: v.z }));
        if (!found.length) { p.onNotice("框里没有方块，再圈一次"); return; }
        const cells = p.selection?.kind === "voxels" ? [...p.selection.cells] : [];
        found.forEach((c) => { if (!cells.some((old) => sameCell(old, c))) cells.push(c); });
        p.onSelectionChange({ kind: "voxels", cells });
        p.onNotice(`圈中了 ${found.length} 块，现在共选 ${cells.length} 块；再选换颜色、删除或移动`);
        return;
      }
      const found = p.doc.objects.filter((o) => inside(new THREE.Vector3(o.x, o.y, o.z))).map((o) => o.id);
      if (!found.length) { p.onNotice("框里没有物体，再圈一次"); return; }
      const ids = p.selection?.kind === "objects" ? [...p.selection.ids] : [];
      found.forEach((id) => { if (!ids.includes(id)) ids.push(id); });
      p.onSelectionChange({ kind: "objects", ids });
      p.onNotice(`圈中了 ${found.length} 个物体，现在共选 ${ids.length} 个；再选换颜色、删除或移动`);
    };

    /** Where a dragged selection would land. Blocks follow the pressed
     *  anchor block: against another block's face when the finger is over
     *  one, otherwise on the floor, with the whole pile keeping its shape.
     *  Objects slide over the floor at their own heights. An impossible
     *  landing stays visible in red instead of snapping somewhere else. */
    const updateMoveTarget = (clientX: number, clientY: number, force = false) => {
      if (!moveCandidate) return;
      const now = performance.now();
      if (!force && now - moveAt < 45) return;
      moveAt = now;
      const p = latest.current;
      const bounds = threeBounds(p.doc.space);
      if (moveCandidate.kind === "voxels" && p.selection?.kind === "voxels") {
        const selected = new Set(p.selection.cells.map(cellKey));
        const other = voxelHits(clientX, clientY).find((h) => !selected.has(cellKey(h.voxel)));
        let target: Cell | null = null;
        if (other?.hit.face) {
          target = {
            x: other.voxel.x + Math.round(other.hit.face.normal.x),
            y: other.voxel.y + Math.round(other.hit.face.normal.y),
            z: other.voxel.z + Math.round(other.hit.face.normal.z),
          };
        } else {
          const ground = groundAt(clientX, clientY);
          if (ground) target = { x: Math.floor(ground.x), y: 0, z: Math.floor(ground.z) };
        }
        if (!target) return;
        const delta = { x: target.x - moveCandidate.anchor.x, y: target.y - moveCandidate.anchor.y, z: target.z - moveCandidate.anchor.z };
        const unselected = new Set(p.doc.voxels.filter((v) => !selected.has(cellKey(v))).map(cellKey));
        moveCandidate.delta = delta;
        moveCandidate.valid = p.selection.cells.every((c) => {
          const next = { x: c.x + delta.x, y: c.y + delta.y, z: c.z + delta.z };
          return next.x >= bounds.minX && next.x < bounds.maxX
            && next.z >= bounds.minZ && next.z < bounds.maxZ
            && next.y >= 0 && next.y < bounds.height
            && !unselected.has(cellKey(next));
        });
        p.onCoordinate(target);
      } else if (moveCandidate.kind === "objects" && p.selection?.kind === "objects") {
        const ground = groundAt(clientX, clientY);
        if (!ground) return;
        moveCandidate.dx = ground.x - moveCandidate.startX;
        moveCandidate.dz = ground.z - moveCandidate.startZ;
        const objects = p.doc.objects.filter((o) => p.selection?.kind === "objects" && p.selection.ids.includes(o.id));
        moveCandidate.valid = objects.every((o) =>
          o.x + (moveCandidate as Extract<MoveCandidate, { kind: "objects" }>).dx >= bounds.minX
          && o.x + (moveCandidate as Extract<MoveCandidate, { kind: "objects" }>).dx <= bounds.maxX
          && o.z + (moveCandidate as Extract<MoveCandidate, { kind: "objects" }>).dz >= bounds.minZ
          && o.z + (moveCandidate as Extract<MoveCandidate, { kind: "objects" }>).dz <= bounds.maxZ);
        const anchor = objects.find((o) => o.id === (moveCandidate as Extract<MoveCandidate, { kind: "objects" }>).anchorId);
        if (anchor) p.onCoordinate({ x: Math.floor(anchor.x + moveCandidate.dx), y: Math.floor(anchor.y), z: Math.floor(anchor.z + moveCandidate.dz) });
      }
      syncSelection();
    };
    const cancelMove = () => {
      moveCandidate = null;
      moveDragging = false;
      hideDragRect();
      syncSelection();
    };

    const tap = (clientX: number, clientY: number) => {
      const p = latest.current;
      const bounds = threeBounds(p.doc.space);
      const ray = rayAt(clientX, clientY);
      if (p.tool === "object") {
        const hit = ray.intersectObjects(objectMeshes, false)[0];
        if (hit) {
          p.onSelect(String(hit.object.userData.id));
          return;
        }
        const ground = groundAt(clientX, clientY);
        if (ground && p.selectedId) {
          p.onCommit({
            ...p.doc,
            objects: p.doc.objects.map((o) => o.id === p.selectedId
              ? { ...o, x: Math.min(bounds.maxX, Math.max(bounds.minX, ground.x)), z: Math.min(bounds.maxZ, Math.max(bounds.minZ, ground.z)) }
              : o),
          });
        }
        return;
      }
      if (p.tool !== "voxel" && p.tool !== "erase" && p.tool !== "paint") return;
      if (shownView(p.doc) !== "voxel") {
        p.onNotice("先切到像素3D，就能一块一块改了");
        return;
      }
      const hits = ray.intersectObjects(voxelMeshes.map((v) => v.mesh), false);
      const hit = hits[0];
      const hitVoxel = hit?.instanceId !== undefined
        ? p.doc.voxels[voxelMeshes.find((v) => v.mesh === hit.object)?.at[hit.instanceId] ?? -1]
        : undefined;
      const chosen = (): Pick<Voxel, "color" | "block"> =>
        p.block === "color" ? { color: p.color } : { color: blockColor(p.block), block: p.block };
      // 对称搭: whatever happens on one side happens on the other, for faces,
      // houses and anything with two ears.
      const cellsOf = (cell: { x: number; y: number; z: number }) =>
        p.symmetry && cell.x !== -cell.x - 1 ? [cell, { ...cell, x: -cell.x - 1 }] : [cell];
      if (p.tool === "erase" || p.tool === "paint") {
        if (!hitVoxel) {
          p.onNotice(p.tool === "erase" ? "点一个方块就能删掉它" : "点一个方块，把它换成下面选好的");
          return;
        }
        const targets = cellsOf(hitVoxel);
        const isTarget = (v: Voxel) => targets.some((c) => c.x === v.x && c.y === v.y && c.z === v.z);
        p.onCommit({
          ...p.doc,
          voxels: p.tool === "erase"
            ? p.doc.voxels.filter((v) => !isTarget(v))
            : p.doc.voxels.map((v) => (isTarget(v) ? { x: v.x, y: v.y, z: v.z, ...chosen() } : v)),
        });
        return;
      }
      let cell: { x: number; y: number; z: number } | null = null;
      if (hitVoxel && hit?.face) {
        cell = {
          x: hitVoxel.x + Math.round(hit.face.normal.x),
          y: hitVoxel.y + Math.round(hit.face.normal.y),
          z: hitVoxel.z + Math.round(hit.face.normal.z),
        };
      } else {
        const ground = groundAt(clientX, clientY);
        if (ground) cell = { x: Math.floor(ground.x), y: 0, z: Math.floor(ground.z) };
      }
      if (!cell) return;
      if (cell.x < bounds.minX || cell.x >= bounds.maxX || cell.z < bounds.minZ || cell.z >= bounds.maxZ || cell.y < 0 || cell.y >= bounds.height) {
        p.onNotice(cell.y >= bounds.height ? "已经到当前高度了，点「加高度」就能继续往上搭" : "这里超出当前地板了，点「扩地板」就能继续往外搭");
        return;
      }
      const fresh = cellsOf(cell).filter((c) =>
        c.x >= bounds.minX && c.x < bounds.maxX && c.z >= bounds.minZ && c.z < bounds.maxZ
        && c.y >= 0 && c.y < bounds.height
        && !p.doc.voxels.some((v) => v.x === c.x && v.y === c.y && v.z === c.z));
      if (!fresh.length) return;
      if (p.doc.voxels.length + fresh.length > MAX_VOXELS) {
        p.onNotice(`最多 ${MAX_VOXELS} 个方块，这样手机不卡`);
        return;
      }
      p.onCommit({ ...p.doc, voxels: [...p.doc.voxels, ...fresh.map((c) => ({ ...c, ...chosen() }))] });
    };

    const pointers = new Map<number, { x: number; y: number }>();
    let start: { x: number; y: number } | null = null;
    let last: { x: number; y: number } | null = null;
    let moved = false;
    let pinch = 0;
    let pinchMid: { x: number; y: number } | null = null;
    let linePoints: { x: number; z: number }[] = [];

    const drawPreview = () => {
      if (preview) {
        scene.remove(preview);
        preview.geometry.dispose();
        preview = null;
      }
      if (linePoints.length > 1) {
        const p = latest.current;
        preview = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(linePoints.map((v) => new THREE.Vector3(v.x, Math.min(p.doc.space.height, Math.max(0, p.lineHeight)) + 0.08, v.z))),
          new THREE.LineBasicMaterial({ color: p.color }),
        );
        scene.add(preview);
      }
      render();
    };

    // 平移: drag the looked-at point along the camera's own right/up, so
    // the scene follows the finger at any orbit angle. The target is
    // clamped around the board, so the work can never be dragged lost.
    const panBy = (dx: number, dy: number) => {
      const c = cameraRef.current;
      camera.updateMatrixWorld();
      const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
      const upv = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
      const perPixel = (2 * c.distance * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(200, host.clientHeight);
      const t = new THREE.Vector3(c.tx, c.ty, c.tz)
        .addScaledVector(right, -dx * perPixel)
        .addScaledVector(upv, dy * perPixel);
      const bounds = threeBounds(latest.current.doc.space);
      c.tx = Math.min(bounds.maxX + 20, Math.max(bounds.minX - 20, t.x));
      c.ty = Math.min(bounds.height + 12, Math.max(-4, t.y));
      c.tz = Math.min(bounds.maxZ + 20, Math.max(bounds.minZ - 20, t.z));
      render();
    };

    const maxDistance = () => {
      const room = latest.current.doc.space;
      return Math.max(64, Math.max(room.width, room.depth, room.height) * 1.7);
    };
    const el = renderer.domElement;
    const down = (e: PointerEvent) => {
      reportCoordinate(e.clientX, e.clientY, true);
      try { el.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
        pinchMid = a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : null;
        moved = true;
        linePoints = [];
        cancelMove();
        drawPreview();
        return;
      }
      start = { x: e.clientX, y: e.clientY };
      last = start;
      moved = false;
      linePoints = [];
      if (latest.current.tool === "select") {
        const p = latest.current;
        moveCandidate = null;
        moveDragging = false;
        hideDragRect();
        if (p.selectionMoving && p.selection?.kind === "voxels") {
          const hit = voxelHits(e.clientX, e.clientY)[0];
          if (hit && p.selection.cells.some((c) => sameCell(c, hit.voxel))) {
            const anchor = { x: hit.voxel.x, y: hit.voxel.y, z: hit.voxel.z };
            moveCandidate = { kind: "voxels", anchor, delta: { x: 0, y: 0, z: 0 }, valid: true };
            p.onCoordinate(anchor);
          }
        } else if (p.selectionMoving && p.selection?.kind === "objects") {
          const hit = objectHits(e.clientX, e.clientY)[0];
          const ground = groundAt(e.clientX, e.clientY);
          if (hit && ground && p.selection.ids.includes(hit.object.id)) {
            moveCandidate = { kind: "objects", anchorId: hit.object.id, startX: ground.x, startZ: ground.z, dx: 0, dz: 0, valid: true };
            p.onCoordinate({ x: Math.floor(hit.object.x), y: Math.floor(hit.object.y), z: Math.floor(hit.object.z) });
          }
        }
        syncSelection();
      }
      if (latest.current.tool === "line") {
        const g = groundAt(e.clientX, e.clientY);
        const bounds = threeBounds(latest.current.doc.space);
        if (g) linePoints = [{ x: Math.min(bounds.maxX, Math.max(bounds.minX, g.x)), z: Math.min(bounds.maxZ, Math.max(bounds.minZ, g.z)) }];
      }
    };
    const move = (e: PointerEvent) => {
      if (!(latest.current.tool === "select" && latest.current.selectionMoving)) reportCoordinate(e.clientX, e.clientY);
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        if (a && b && pinch) {
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          cameraRef.current.distance = Math.min(maxDistance(), Math.max(8, cameraRef.current.distance * (pinch / Math.max(1, d))));
          pinch = d;
          // Two fingers travelling together pan, spreading zooms — both
          // at once, the way a phone map behaves.
          const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          if (pinchMid) panBy(mid.x - pinchMid.x, mid.y - pinchMid.y);
          pinchMid = mid;
          render();
        }
        return;
      }
      if (!start || !last) return;
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 7) moved = true;
      if (latest.current.tool === "select") {
        if (moved && latest.current.selectionMoving && moveCandidate) {
          const first = !moveDragging;
          moveDragging = true;
          updateMoveTarget(e.clientX, e.clientY, first);
        } else if (moved && !latest.current.selectionMoving && latest.current.selectionMultiple && start) {
          showDragRect(start, { x: e.clientX, y: e.clientY });
        }
      } else if (latest.current.tool === "line") {
        const g = groundAt(e.clientX, e.clientY);
        const prev = linePoints[linePoints.length - 1];
        if (g && (!prev || Math.hypot(g.x - prev.x, g.z - prev.z) > 0.25) && linePoints.length < 120) {
          const bounds = threeBounds(latest.current.doc.space);
          linePoints.push({ x: Math.min(bounds.maxX, Math.max(bounds.minX, g.x)), z: Math.min(bounds.maxZ, Math.max(bounds.minZ, g.z)) });
          drawPreview();
        }
      } else if (latest.current.tool === "pan") {
        if (moved) panBy(e.clientX - last.x, e.clientY - last.y);
      } else if (moved) {
        cameraRef.current.yaw -= (e.clientX - last.x) * 0.008;
        cameraRef.current.pitch = Math.min(1.25, Math.max(0.12, cameraRef.current.pitch + (e.clientY - last.y) * 0.006));
        render();
      }
      last = { x: e.clientX, y: e.clientY };
    };
    const up = (e: PointerEvent) => {
      if (!(latest.current.tool === "select" && latest.current.selectionMoving)) reportCoordinate(e.clientX, e.clientY, true);
      const wasPinch = pointers.size > 1;
      pointers.delete(e.pointerId);
      if (wasPinch) { pinchMid = null; cancelMove(); latest.current.onCameraChange(); return; }
      const p = latest.current;
      if (p.tool === "select") {
        hideDragRect();
        if (e.type === "pointercancel") {
          cancelMove();
        } else if (p.selectionMoving) {
          if (moveDragging && moveCandidate) {
            updateMoveTarget(e.clientX, e.clientY, true);
            const candidate = moveCandidate;
            moveCandidate = null;
            moveDragging = false;
            if (!candidate.valid) {
              p.onNotice("红色位置放不下（撞上别的方块或超出空间），选中的还在原处，可以再拖一次");
            } else if (candidate.kind === "voxels" && p.selection?.kind === "voxels") {
              const d = candidate.delta;
              if (!d.x && !d.y && !d.z) {
                p.onNotice("选中的还在原处，按住已选中的一块拖到新位置");
              } else {
                const selected = new Set(p.selection.cells.map(cellKey));
                const cells = p.selection.cells.map((c) => ({ x: c.x + d.x, y: c.y + d.y, z: c.z + d.z }));
                // One ordinary content commit for the whole pile: server
                // undo history, autosave and other devices come with it.
                p.onCommit({
                  ...p.doc,
                  voxels: p.doc.voxels.map((v) => (selected.has(cellKey(v)) ? { ...v, x: v.x + d.x, y: v.y + d.y, z: v.z + d.z } : v)),
                });
                p.onSelectionChange({ kind: "voxels", cells });
                p.onSelectionMovingChange(false);
                p.onNotice(`选中的 ${cells.length} 块一起挪好了，点撤销能整组回去`);
              }
            } else if (candidate.kind === "objects" && p.selection?.kind === "objects") {
              if (Math.abs(candidate.dx) < 0.01 && Math.abs(candidate.dz) < 0.01) {
                p.onNotice("选中的还在原处，按住已选中的物体拖到新位置");
              } else {
                const ids = p.selection.ids;
                p.onCommit({
                  ...p.doc,
                  objects: p.doc.objects.map((o) => (ids.includes(o.id)
                    ? { ...o, x: Math.round((o.x + candidate.dx) * 1000) / 1000, z: Math.round((o.z + candidate.dz) * 1000) / 1000 }
                    : o)),
                });
                p.onSelectionMovingChange(false);
                p.onNotice(`选中的 ${ids.length} 个物体一起挪好了，点撤销能整组回去`);
              }
            }
            syncSelection();
          } else if (!moveCandidate) {
            p.onNotice(p.selection?.kind === "objects" ? "移动时按住一个已选中的物体拖动" : "移动时按住一块已选中的方块拖动，整组会一起走");
          } else {
            moveCandidate = null;
            syncSelection();
          }
        } else if (moved && p.selectionMultiple && start) {
          selectRectangle(start, { x: e.clientX, y: e.clientY });
        } else if (!moved) {
          selectAt(e.clientX, e.clientY);
        }
      } else if (p.tool === "line" && linePoints.length > 1) {
        p.onCommit({
          ...p.doc,
          lines: [...p.doc.lines.slice(-39), { id: uid(), color: p.color, height: Math.min(p.doc.space.height, Math.max(0, p.lineHeight)), points: linePoints }],
        });
      } else if (!moved) {
        tap(e.clientX, e.clientY);
      }
      linePoints = [];
      drawPreview();
      start = null;
      last = null;
      latest.current.onCameraChange();
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      cameraRef.current.distance = Math.min(maxDistance(), Math.max(8, cameraRef.current.distance + e.deltaY * 0.02));
      render();
      latest.current.onCameraChange();
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("wheel", wheel);
      latest.current.screenshotRef.current = null;
      renderer.dispose();
      el.remove();
    };
    // The scene is built once; live props come through `latest`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (error) {
    return <div className="flex h-full w-full items-center justify-center rounded-md bg-white px-6 text-center text-sm text-[#5b6b80]">{error}</div>;
  }
  return <div ref={hostRef} className="relative h-full w-full overflow-hidden rounded-md shadow-[0_2px_14px_rgba(27,37,55,0.22)]" />;
}
