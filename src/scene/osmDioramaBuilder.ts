import * as THREE from "three";
import type { OsmCellData, OsmRoad } from "../types/ipc";
import { MOOD_PALETTES, type LightingMood } from "./lightingAndTiltShift";
import { cellBounds, type LocalPoint, type LocalProjector } from "./projection";

/**
 * 6 warm Overcooked miniature building palettes (wall + roof).
 */
export const OVERCOOKED_BUILDING_PALETTES: Array<{ wall: number; roof: number }> = [
  { wall: 0xffe6cc, roof: 0xe86f51 }, // warm cream + terracotta
  { wall: 0xfff3d6, roof: 0xf4a261 }, // butter + tangerine
  { wall: 0xfce1e4, roof: 0xd65c74 }, // blush + berry
  { wall: 0xe0f0ea, roof: 0x3d8b7d }, // mint cream + teal
  { wall: 0xf2e4d8, roof: 0x8f5b43 }, // latte + cocoa
  { wall: 0xe7ecf8, roof: 0x5c73a8 }, // sky milk + slate blue
];

/**
 * Speed-colored ribbon ramp:
 * 0–15 km/h  -> amber (0xf59e0b)
 * 15–45 km/h -> emerald (0x10b981)
 * 45+ km/h   -> red (0xef4444)
 */
export function speedToRibbonColor(speedKmh: number): number {
  if (speedKmh < 15) return 0xf59e0b;
  if (speedKmh < 45) return 0x10b981;
  return 0xef4444;
}

function hash2d(a: number, b: number): number {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

const meadowTextureCache = new Map<LightingMood, THREE.CanvasTexture>();
const facadeTextureCache = new Map<string, THREE.CanvasTexture>();
let cachedLightPoolTexture: THREE.CanvasTexture | null = null;

function createSafeCanvas(
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null } {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext("2d");
  } catch {
    ctx = null;
  }
  return { canvas, ctx };
}

function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, "0")}`;
}

/**
 * Creates (and caches) a subtle Overcooked patchwork grass/tile ground texture.
 * Safe in jsdom environments where Canvas 2D context may return null.
 */
export function createMeadowGroundTexture(mood: LightingMood): THREE.CanvasTexture {
  const cached = meadowTextureCache.get(mood);
  if (cached) return cached;

  const { canvas, ctx } = createSafeCanvas(256, 256);
  if (ctx) {
    const palettes: Record<
      LightingMood,
      { a: string; b: string; highlight: string; speck: string; line: string }
    > = {
      day: {
        a: "#a8d994",
        b: "#9fd18b",
        highlight: "#b6e3a2",
        speck: "rgba(92, 148, 72, 0.22)",
        line: "rgba(255, 255, 255, 0.08)",
      },
      sunset: {
        a: "#92b37e",
        b: "#86a773",
        highlight: "#a4c08d",
        speck: "rgba(104, 118, 66, 0.24)",
        line: "rgba(255, 224, 178, 0.08)",
      },
      night: {
        a: "#304c5c",
        b: "#2a4454",
        highlight: "#3b5d70",
        speck: "rgba(104, 152, 174, 0.16)",
        line: "rgba(155, 195, 224, 0.06)",
      },
    };
    const pal = palettes[mood];
    const tileSize = 64;

    ctx.fillStyle = pal.a;
    ctx.fillRect(0, 0, 256, 256);

    for (let y = 0; y < 4; y += 1) {
      for (let x = 0; x < 4; x += 1) {
        const isAlt = (x + y) % 2 === 1;
        ctx.fillStyle = isAlt ? pal.b : pal.a;
        ctx.fillRect(x * tileSize, y * tileSize, tileSize, tileSize);

        // Subtle inner patchwork bevel
        ctx.strokeStyle = pal.line;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x * tileSize + 1, y * tileSize + 1, tileSize - 2, tileSize - 2);
      }
    }

    // Small decorative grass tufts / tabletop grain
    for (let i = 0; i < 64; i += 1) {
      const sx = hash2d(i * 3.1, 1.7) * 256;
      const sy = hash2d(2.3, i * 4.7) * 256;
      const r = 1.5 + hash2d(i, i * 2) * 2.5;
      ctx.fillStyle = i % 3 === 0 ? pal.highlight : pal.speck;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData.shared = true;
  meadowTextureCache.set(mood, tex);
  return tex;
}

/**
 * Creates (and caches) a cozy facade texture with multi-pane lit windows in
 * sunset/night moods and subtle pastel shutters in day mood.
 */
export function createFacadeWindowTexture(
  wallHex: number,
  mood: LightingMood,
): THREE.CanvasTexture {
  const key = `${wallHex.toString(16)}_${mood}`;
  const cached = facadeTextureCache.get(key);
  if (cached) return cached;

  const { canvas, ctx } = createSafeCanvas(128, 128);
  if (ctx) {
    ctx.fillStyle = hexToCss(wallHex);
    ctx.fillRect(0, 0, 128, 128);

    // Subtle horizontal floor trim bands
    const floorRows = 4;
    const cols = 4;
    const cellW = 128 / cols;
    const cellH = 128 / floorRows;

    for (let r = 0; r < floorRows; r += 1) {
      ctx.fillStyle =
        mood === "night" ? "rgba(18, 24, 42, 0.22)" : "rgba(120, 90, 70, 0.08)";
      ctx.fillRect(0, r * cellH, 128, 2);

      for (let c = 0; c < cols; c += 1) {
        const seed = hash2d(c * 13 + wallHex % 97, r * 17 + wallHex % 53);
        const wx = c * cellW + 7;
        const wy = r * cellH + 7;
        const ww = cellW - 14;
        const wh = cellH - 13;

        if (mood === "day") {
          // Subtle pastel shutters flanking the window
          ctx.fillStyle = seed > 0.5 ? "rgba(122, 166, 152, 0.55)" : "rgba(196, 134, 122, 0.45)";
          ctx.fillRect(wx - 3.5, wy, 3, wh);
          ctx.fillRect(wx + ww + 0.5, wy, 3, wh);

          // Soft sky-tinted glass
          ctx.fillStyle = seed > 0.35 ? "#8fb3c9" : "#a8cadb";
          ctx.fillRect(wx, wy, ww, wh);
          ctx.strokeStyle = "#fffaf0";
          ctx.lineWidth = 1.5;
          ctx.strokeRect(wx, wy, ww, wh);
        } else {
          const isLit = seed > (mood === "night" ? 0.22 : 0.35);
          if (isLit) {
            ctx.fillStyle =
              mood === "night"
                ? seed > 0.65
                  ? "#ffe28a"
                  : "#ffca62"
                : "#ffd479";
          } else {
            ctx.fillStyle = mood === "night" ? "#2e3a59" : "#56607d";
          }
          ctx.fillRect(wx, wy, ww, wh);

          // Window frame & sill
          ctx.strokeStyle = mood === "night" ? "#232a3d" : "#5c4338";
          ctx.lineWidth = 1.5;
          ctx.strokeRect(wx, wy, ww, wh);
        }

        // Cross mullions (multi-pane look)
        ctx.strokeStyle = mood === "day" ? "#fffaf0" : "#3a3236";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(wx + ww * 0.5, wy);
        ctx.lineTo(wx + ww * 0.5, wy + wh);
        ctx.moveTo(wx, wy + wh * 0.5);
        ctx.lineTo(wx + ww, wy + wh * 0.5);
        ctx.stroke();
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(0.08, 0.08);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData.shared = true;
  facadeTextureCache.set(key, tex);
  return tex;
}

function getLightPoolTexture(): THREE.CanvasTexture {
  if (cachedLightPoolTexture) return cachedLightPoolTexture;

  const { canvas, ctx } = createSafeCanvas(64, 64);
  if (ctx) {
    const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 31);
    grad.addColorStop(0, "rgba(255, 224, 138, 0.65)");
    grad.addColorStop(0.45, "rgba(255, 200, 102, 0.25)");
    grad.addColorStop(1, "rgba(255, 190, 90, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.userData.shared = true;
  cachedLightPoolTexture = tex;
  return tex;
}

function createWindowEmissiveMaterial(
  color: number,
  mood: LightingMood,
  uvRepeat = 0.08,
): THREE.MeshStandardMaterial {
  const p = MOOD_PALETTES[mood];
  const baseTex = createFacadeWindowTexture(color, mood);
  let map = baseTex;
  if (uvRepeat !== 0.08) {
    // Fallback box geometry uses 0..1 UVs, so clone a view sharing the image
    const clone = baseTex.clone();
    clone.repeat.set(uvRepeat, uvRepeat);
    clone.needsUpdate = true;
    clone.userData.shared = false;
    map = clone;
  }

  return new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map,
    roughness: 0.72,
    metalness: 0.04,
    emissive: mood === "day" ? 0x000000 : p.windowEmissive,
    emissiveMap: mood === "day" ? null : map,
    emissiveIntensity:
      mood === "day" ? 0 : mood === "night" ? p.windowEmissiveIntensity * 0.55 : p.windowEmissiveIntensity * 0.4,
  });
}

function polygonToShape(points: LocalPoint[]): THREE.Shape | null {
  if (points.length < 3) return null;
  const shape = new THREE.Shape();
  // Shape lies in XY; when rotated -PI/2 around X, shape (x, y) maps to world (x, 0, -y)
  shape.moveTo(points[0].x, -points[0].z);
  for (let i = 1; i < points.length; i += 1) {
    shape.lineTo(points[i].x, -points[i].z);
  }
  shape.closePath();
  return shape;
}

function buildRoadCenterline(
  points: LocalPoint[],
  y: number,
  color: number,
): THREE.Mesh | null {
  const dashLen = 4.5;
  const gapLen = 4.5;
  const halfW = 0.22;
  const positions: number[] = [];
  const indices: number[] = [];
  let vertCount = 0;

  let accum = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const segLen = Math.hypot(dx, dz);
    if (segLen < 0.1) continue;
    const ux = dx / segLen;
    const uz = dz / segLen;
    const nx = -uz;
    const nz = ux;

    let dist = 0;
    while (dist < segLen) {
      const cycle = (accum + dist) % (dashLen + gapLen);
      if (cycle < dashLen) {
        const take = Math.min(dashLen - cycle, segLen - dist);
        if (take > 0.25) {
          const sx = a.x + ux * dist;
          const sz = a.z + uz * dist;
          const ex = a.x + ux * (dist + take);
          const ez = a.z + uz * (dist + take);

          positions.push(sx + nx * halfW, y, sz + nz * halfW);
          positions.push(sx - nx * halfW, y, sz - nz * halfW);
          positions.push(ex + nx * halfW, y, ez + nz * halfW);
          positions.push(ex - nx * halfW, y, ez - nz * halfW);

          indices.push(vertCount, vertCount + 1, vertCount + 2);
          indices.push(vertCount + 1, vertCount + 3, vertCount + 2);
          vertCount += 4;
        }
        dist += Math.max(0.25, take);
      } else {
        dist += dashLen + gapLen - cycle;
      }
    }
    accum += segLen;
  }

  if (vertCount === 0) return null;

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();

  const mat = new THREE.MeshBasicMaterial({
    color,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.name = "road-centerline";
  mesh.userData.isCenterline = true;
  return mesh;
}

function isBlockedByRoadsOrRoute(
  x: number,
  z: number,
  ownRoadIdx: number,
  allRoads: Array<{ pts: LocalPoint[]; width: number }>,
  routeLocal: LocalPoint[],
): boolean {
  if (routeLocal.length >= 2 && distToPolyline(x, z, routeLocal) < 5.5) {
    return true;
  }
  for (let idx = 0; idx < allRoads.length; idx += 1) {
    if (idx === ownRoadIdx) continue;
    const other = allRoads[idx];
    if (other.pts.length < 2) continue;
    if (distToPolyline(x, z, other.pts) < other.width * 0.5 + 1.8) {
      return true;
    }
  }
  return false;
}

function buildStreetlampsForRoad(
  points: LocalPoint[],
  widthM: number,
  mood: LightingMood,
  ownRoadIdx = -1,
  allRoads: Array<{ pts: LocalPoint[]; width: number }> = [],
  routeLocal: LocalPoint[] = [],
): THREE.Group[] {
  const lamps: THREE.Group[] = [];
  if (points.length < 2) return lamps;

  const spacing = 45;
  const curbOffset = widthM * 0.5 + 1.25;
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0x2f3542,
    roughness: 0.65,
    metalness: 0.35,
  });
  const isLit = mood !== "day";
  const bulbMat = new THREE.MeshStandardMaterial({
    color: isLit ? 0xffe49e : 0xfaf0d7,
    emissive: isLit ? 0xffc857 : 0x000000,
    emissiveIntensity: mood === "night" ? 1.8 : mood === "sunset" ? 1.0 : 0.0,
    roughness: 0.25,
  });
  const poolMat = isLit
    ? new THREE.MeshBasicMaterial({
        map: getLightPoolTexture(),
        transparent: true,
        opacity: mood === "night" ? 0.5 : 0.25,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    : null;

  const poleGeom = new THREE.CylinderGeometry(0.14, 0.2, 5.2, 6);
  const armGeom = new THREE.BoxGeometry(0.18, 0.16, 1.1);
  const bulbGeom = new THREE.SphereGeometry(0.42, 8, 6);
  const poolGeom = isLit ? new THREE.PlaneGeometry(9.0, 9.0) : null;

  let accum = spacing * 0.5;
  let lampIdx = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const segLen = Math.hypot(dx, dz);
    if (segLen < 1) continue;
    const ux = dx / segLen;
    const uz = dz / segLen;
    const nx = -uz;
    const nz = ux;

    let dist = 0;
    while (accum + (segLen - dist) >= spacing) {
      const step = spacing - accum;
      dist += step;
      accum = 0;

      const side = lampIdx % 2 === 0 ? 1 : -1;
      let lx = a.x + ux * dist + nx * curbOffset * side;
      let lz = a.z + uz * dist + nz * curbOffset * side;
      let placedSide = side;

      if (isBlockedByRoadsOrRoute(lx, lz, ownRoadIdx, allRoads, routeLocal)) {
        const altX = a.x + ux * dist - nx * curbOffset * side;
        const altZ = a.z + uz * dist - nz * curbOffset * side;
        if (isBlockedByRoadsOrRoute(altX, altZ, ownRoadIdx, allRoads, routeLocal)) {
          dist += spacing;
          lampIdx += 1;
          continue;
        }
        lx = altX;
        lz = altZ;
        placedSide = -side;
      }

      const lamp = new THREE.Group();
      lamp.name = "streetlamp";
      lamp.userData.isStreetlamp = true;
      lamp.position.set(lx, 0, lz);
      lamp.rotation.y = Math.atan2(-nx * placedSide, -nz * placedSide);

      const pole = new THREE.Mesh(poleGeom, poleMat);
      pole.position.y = 2.6;
      pole.castShadow = true;
      lamp.add(pole);

      const arm = new THREE.Mesh(armGeom, poleMat);
      arm.position.set(0, 5.1, 0.45);
      lamp.add(arm);

      const bulb = new THREE.Mesh(bulbGeom, bulbMat);
      bulb.position.set(0, 4.9, 0.9);
      lamp.add(bulb);

      if (poolMat && poolGeom) {
        const pool = new THREE.Mesh(poolGeom, poolMat);
        pool.rotation.x = -Math.PI / 2;
        pool.position.set(0, 0.14, 0.9);
        lamp.add(pool);
      }

      lamps.push(lamp);
      lampIdx += 1;
    }
    accum += segLen - dist;
  }

  return lamps;
}

/**
 * Computes Y elevation for a road ribbon based on class, layer, bridge, and tunnel flags.
 * - Tunnel / underpass: 0.03
 * - Bridge / positive layer: 0.18 + min(3, max(1, layer)) * 2.6 (clear overhead deck)
 * - Surface motorway: 0.18
 * - Surface motorway_link ramp: 0.14 (tucks slightly under main motorway deck)
 * - Surface road (default): 0.08
 */
export function computeRoadElevationY(
  road: Pick<OsmRoad, "class" | "layer" | "isBridge" | "isTunnel">,
): number {
  const layer = road.layer ?? 0;
  if (road.isTunnel || layer < 0) {
    return 0.03;
  }
  if (road.isBridge || layer > 0) {
    return 0.18 + Math.min(3, Math.max(1, layer)) * 2.6;
  }
  if (road.class === "motorway") {
    return 0.18;
  }
  if (road.class === "motorway_link") {
    return 0.14;
  }
  return 0.08;
}

function buildRoadRibbon(
  points: LocalPoint[],
  widthM: number,
  yOffset: number,
  color: number,
  borderColor?: number,
  mood: LightingMood = "day",
  dashColor?: number,
  omitCenterline = false,
): THREE.Group {
  const group = new THREE.Group();
  if (points.length < 2) return group;

  const makeStrip = (w: number, y: number, col: number): THREE.Mesh => {
    const positions: number[] = [];
    const indices: number[] = [];
    const half = w * 0.5;

    for (let i = 0; i < points.length; i += 1) {
      const prev = points[Math.max(0, i - 1)];
      const next = points[Math.min(points.length - 1, i + 1)];
      let dx = next.x - prev.x;
      let dz = next.z - prev.z;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len;
      dz /= len;
      const nx = -dz;
      const nz = dx;

      positions.push(points[i].x + nx * half, y, points[i].z + nz * half);
      positions.push(points[i].x - nx * half, y, points[i].z - nz * half);

      if (i > 0) {
        const base = (i - 1) * 2;
        indices.push(base, base + 1, base + 2);
        indices.push(base + 1, base + 3, base + 2);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geom.setIndex(indices);
    geom.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      color: col,
      roughness: 0.9,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.receiveShadow = true;
    return mesh;
  };

  if (borderColor !== undefined) {
    group.add(makeStrip(widthM + 1.8, yOffset, borderColor));
    group.add(makeStrip(widthM, yOffset + 0.04, color));
    if (widthM >= 6 && !omitCenterline) {
      const resolvedDashColor = dashColor ?? (mood === "night" ? 0xffe28a : 0xf6d56a);
      const centerline = buildRoadCenterline(points, yOffset + 0.08, resolvedDashColor);
      if (centerline) group.add(centerline);
    }
  } else {
    group.add(makeStrip(widthM, yOffset, color));
  }

  return group;
}

function createLowPolyTree(scale: number, seed: number): THREE.Group {
  const tree = new THREE.Group();
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x7c5335, roughness: 0.9 });
  const leafColors = [0x4f9d5a, 0x62b462, 0x3e8855, 0x7ac26b];
  const leafMat = new THREE.MeshStandardMaterial({
    color: leafColors[Math.floor(seed * leafColors.length) % leafColors.length],
    roughness: 0.8,
  });

  const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.32 * scale, 0.45 * scale, 2.2 * scale, 6),
    trunkMat,
  );
  trunk.position.y = 1.1 * scale;
  trunk.castShadow = true;
  tree.add(trunk);

  const puff1 = new THREE.Mesh(new THREE.DodecahedronGeometry(1.7 * scale, 0), leafMat);
  puff1.position.y = 3.0 * scale;
  puff1.castShadow = true;
  tree.add(puff1);

  const puff2 = new THREE.Mesh(new THREE.DodecahedronGeometry(1.25 * scale, 0), leafMat);
  puff2.position.set(0.8 * scale, 2.5 * scale, 0.4 * scale);
  puff2.castShadow = true;
  tree.add(puff2);

  return tree;
}

function distToPolyline(x: number, z: number, poly: LocalPoint[]): number {
  let minD = Infinity;
  for (let i = 0; i < poly.length - 1; i += 1) {
    const a = poly[i];
    const b = poly[i + 1];
    const vx = b.x - a.x;
    const vz = b.z - a.z;
    const lenSq = vx * vx + vz * vz;
    let t = 0;
    if (lenSq > 1e-6) {
      t = Math.max(0, Math.min(1, ((x - a.x) * vx + (z - a.z) * vz) / lenSq));
    }
    const px = a.x + t * vx;
    const pz = a.z + t * vz;
    const d = Math.hypot(x - px, z - pz);
    if (d < minD) minD = d;
  }
  return minD;
}

function buildProceduralFallbackContent(
  group: THREE.Group,
  cell: OsmCellData,
  projector: LocalProjector,
  fallbackRoutePts: [number, number][],
  mood: LightingMood,
  quality: "full" | "lite" = "full",
): void {
  const isLite = quality === "lite";
  const bounds = cellBounds(cell.cellX, cell.cellY);
  const sw = projector.latLonToMeters(bounds.south, bounds.west);
  const ne = projector.latLonToMeters(bounds.north, bounds.east);

  const minX = Math.min(sw.x, ne.x);
  const maxX = Math.max(sw.x, ne.x);
  const minZ = Math.min(sw.z, ne.z);
  const maxZ = Math.max(sw.z, ne.z);

  const routeLocal = fallbackRoutePts.map(([lat, lon]) =>
    projector.latLonToMeters(lat, lon),
  );

  // Subtle cream-bordered fallback track guide if no real roads are available
  if (routeLocal.length >= 2) {
    group.add(buildRoadRibbon(routeLocal, 7.5, 0.08, 0x3b404e, 0xf5ebd6, mood));
    if (!isLite) {
      const lamps = buildStreetlampsForRoad(routeLocal, 7.5, mood);
      for (const lamp of lamps) group.add(lamp);
    }
  }

  const liteMats = isLite
    ? OVERCOOKED_BUILDING_PALETTES.map(
        (pal) => new THREE.MeshBasicMaterial({ color: pal.wall, side: THREE.DoubleSide }),
      )
    : null;

  // Deterministically scatter stylized buildings & trees >= 24 m from the GPS road buffer
  const cols = 6;
  const rows = 6;
  const stepX = (maxX - minX) / cols;
  const stepZ = (maxZ - minZ) / rows;
  const ROAD_BUFFER_M = 24;

  let placed = 0;
  for (let gx = 0; gx < cols; gx += 1) {
    for (let gz = 0; gz < rows; gz += 1) {
      const seed = hash2d(cell.cellX * 31 + gx, cell.cellY * 31 + gz);
      const jitterX = (seed - 0.5) * stepX * 0.45;
      const jitterZ = (hash2d(cell.cellY * 17 + gz, cell.cellX * 19 + gx) - 0.5) * stepZ * 0.45;
      const x = minX + (gx + 0.5) * stepX + jitterX;
      const z = minZ + (gz + 0.5) * stepZ + jitterZ;

      if (routeLocal.length >= 2 && distToPolyline(x, z, routeLocal) < ROAD_BUFFER_M) {
        continue;
      }

      if (seed > 0.34) {
        const palIdx = Math.floor(seed * OVERCOOKED_BUILDING_PALETTES.length) % OVERCOOKED_BUILDING_PALETTES.length;
        const pal = OVERCOOKED_BUILDING_PALETTES[palIdx];
        const w = 14 + seed * 16;
        const d = 14 + hash2d(gx + 3, gz + 7) * 16;

        if (isLite && liteMats) {
          const hw = w * 0.5;
          const hd = d * 0.5;
          const shape = polygonToShape([
            { x: x - hw, z: z - hd },
            { x: x + hw, z: z - hd },
            { x: x + hw, z: z + hd },
            { x: x - hw, z: z + hd },
          ]);
          if (shape) {
            const flatMesh = new THREE.Mesh(
              new THREE.ShapeGeometry(shape),
              liteMats[palIdx],
            );
            flatMesh.rotation.x = -Math.PI / 2;
            flatMesh.position.y = 0.12;
            flatMesh.castShadow = false;
            flatMesh.userData.isBuildingFootprint = true;
            group.add(flatMesh);
            placed += 1;
          }
          continue;
        }

        const h = 7 + seed * 14;

        const body = new THREE.Mesh(
          new THREE.BoxGeometry(w, h, d),
          createWindowEmissiveMaterial(pal.wall, mood, 1),
        );
        body.position.set(x, h * 0.5, z);
        body.castShadow = true;
        body.receiveShadow = true;
        group.add(body);

        // Stepped Overcooked cornice + pitched pyramid roof
        const roofMat = new THREE.MeshStandardMaterial({ color: pal.roof, roughness: 0.65 });
        const cornice = new THREE.Mesh(new THREE.BoxGeometry(w + 1.4, 1.0, d + 1.4), roofMat);
        cornice.position.set(x, h + 0.5, z);
        cornice.castShadow = true;
        group.add(cornice);

        const roofH = Math.min(6.5, Math.min(w, d) * 0.32);
        const pitched = new THREE.Mesh(
          new THREE.ConeGeometry(Math.max(w, d) * 0.62, roofH, 4),
          roofMat,
        );
        pitched.rotation.y = Math.PI / 4;
        pitched.scale.set(w / Math.max(w, d), 1, d / Math.max(w, d));
        pitched.position.set(x, h + 1.0 + roofH * 0.5, z);
        pitched.castShadow = true;
        group.add(pitched);

        placed += 1;
      } else if (!isLite) {
        const tree = createLowPolyTree(1.2 + seed * 1.1, seed);
        tree.position.set(x, 0, z);
        group.add(tree);
        placed += 1;
      }
    }
  }

  group.userData.fallbackCount = placed;
}

/**
 * Builds a Three.js Group for a single 750 m × 750 m OSM cell.
 * When `offlineFallback` is true (or cell has no buildings/roads), generates
 * deterministic stylized Overcooked blocks and trees cleanly outside the road buffer.
 * When `quality === "lite"`, renders flat pastel building footprints and skips
 * streetlamps, park trees, extrusions, bevels, shadows, and facade window textures.
 */
export function buildCellGroup(
  cell: OsmCellData,
  projector: LocalProjector,
  fallbackRoutePts: [number, number][] = [],
  mood: LightingMood = "day",
  quality: "full" | "lite" = "full",
): THREE.Group {
  const isLite = quality === "lite";
  const group = new THREE.Group();
  group.name = `osm-cell-${cell.cellX}-${cell.cellY}`;
  group.userData.offlineFallback = cell.offlineFallback;
  group.userData.popStartSec = -1;
  group.userData.quality = quality;

  const isEmpty =
    cell.buildings.length === 0 &&
    cell.roads.length === 0 &&
    cell.waters.length === 0 &&
    cell.parks.length === 0;

  if (cell.offlineFallback || isEmpty) {
    buildProceduralFallbackContent(group, cell, projector, fallbackRoutePts, mood, quality);
    return group;
  }

  // Water canals (stylized teal)
  const waterMat = isLite
    ? new THREE.MeshBasicMaterial({ color: 0x3ec1c9, side: THREE.DoubleSide })
    : new THREE.MeshStandardMaterial({
        color: 0x3ec1c9,
        roughness: 0.25,
        metalness: 0.15,
        side: THREE.DoubleSide,
      });
  for (const ring of cell.waters) {
    const localPts = ring.map(([lat, lon]) => projector.latLonToMeters(lat, lon));
    if (localPts.length >= 3) {
      const shape = polygonToShape(localPts);
      if (shape) {
        const geom = new THREE.ShapeGeometry(shape);
        const mesh = new THREE.Mesh(geom, waterMat);
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.y = 0.03;
        group.add(mesh);
      }
    } else if (localPts.length === 2) {
      group.add(buildRoadRibbon(localPts, 8, 0.03, 0x3ec1c9, undefined, mood));
    }
  }

  // Parks with puffy low-poly trees (flat ShapeGeometry only in lite mode)
  const parkMat = isLite
    ? new THREE.MeshBasicMaterial({ color: 0x78c679, side: THREE.DoubleSide })
    : new THREE.MeshStandardMaterial({
        color: 0x78c679,
        roughness: 0.88,
        side: THREE.DoubleSide,
      });
  for (let pIdx = 0; pIdx < cell.parks.length; pIdx += 1) {
    const ring = cell.parks[pIdx];
    const localPts = ring.map(([lat, lon]) => projector.latLonToMeters(lat, lon));
    const shape = polygonToShape(localPts);
    if (!shape) continue;
    const geom = new THREE.ShapeGeometry(shape);
    const mesh = new THREE.Mesh(geom, parkMat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = 0.05;
    mesh.receiveShadow = !isLite;
    group.add(mesh);

    if (isLite) continue;

    // Scatter up to 6 trees inside the park bounding area
    let sumX = 0;
    let sumZ = 0;
    for (const pt of localPts) {
      sumX += pt.x;
      sumZ += pt.z;
    }
    const cx = sumX / localPts.length;
    const cz = sumZ / localPts.length;
    const treeCount = Math.min(6, Math.max(2, Math.floor(localPts.length / 2)));
    for (let t = 0; t < treeCount; t += 1) {
      const angle = (t / treeCount) * Math.PI * 2;
      const seed = hash2d(pIdx + t, cell.cellX + cell.cellY);
      const radius = 3 + seed * 10;
      const tree = createLowPolyTree(0.95 + seed * 0.65, seed);
      tree.position.set(cx + Math.cos(angle) * radius, 0, cz + Math.sin(angle) * radius);
      group.add(tree);
    }
  }

  // Cream-bordered charcoal roads with dashed centerlines (& cozy streetlamps in full mode)
  const routeLocal = fallbackRoutePts.map(([lat, lon]) =>
    projector.latLonToMeters(lat, lon),
  );
  const projectedRoads = cell.roads.map((road) => {
    const isLink = road.class === "motorway_link" || road.class === "trunk_link";
    const baseWidth = Math.max(4.5, Math.min(18, road.widthM || 7.5));
    return {
      pts: road.points.map(([lat, lon]) => projector.latLonToMeters(lat, lon)),
      width: isLink ? Math.min(baseWidth, 6.5) : baseWidth,
      y: computeRoadElevationY(road),
      road,
    };
  });

  for (let rIdx = 0; rIdx < projectedRoads.length; rIdx += 1) {
    const { pts, width, y, road } = projectedRoads[rIdx];
    const isLink = road.class === "motorway_link" || road.class === "trunk_link";
    if (y <= 0.04) {
      const ribbon = buildRoadRibbon(pts, width, y, 0x252a36, undefined, mood, undefined, true);
      ribbon.userData.roadElevationY = y;
      ribbon.userData.roadClass = road.class;
      ribbon.userData.isTunnel = true;
      group.add(ribbon);
    } else if (y >= 1.5) {
      const ribbon = buildRoadRibbon(pts, width, y, 0x363d4d, 0x9aa4b6, mood, 0xdce4f0, false);
      ribbon.userData.roadElevationY = y;
      ribbon.userData.roadClass = road.class;
      ribbon.userData.isBridge = Boolean(road.isBridge);
      group.add(ribbon);
    } else if (y >= 0.18) {
      const ribbon = buildRoadRibbon(pts, width, y, 0x323846, 0x8c96a8, mood, 0xdce4f0, false);
      ribbon.userData.roadElevationY = y;
      ribbon.userData.roadClass = road.class;
      ribbon.userData.isBridge = Boolean(road.isBridge);
      group.add(ribbon);
      if (!isLite) {
        const lamps = buildStreetlampsForRoad(
          pts,
          width,
          mood,
          rIdx,
          projectedRoads,
          routeLocal,
        );
        for (const lamp of lamps) group.add(lamp);
      }
    } else if (isLink) {
      const ribbon = buildRoadRibbon(pts, width, y, 0x2d3340, 0x5c6678, mood, undefined, true);
      ribbon.userData.roadElevationY = y;
      ribbon.userData.roadClass = road.class;
      group.add(ribbon);
    } else {
      const ribbon = buildRoadRibbon(pts, width, y, 0x3b404e, 0xf5ebd6, mood);
      ribbon.userData.roadElevationY = y;
      ribbon.userData.roadClass = road.class;
      group.add(ribbon);
      if (!isLite) {
        const lamps = buildStreetlampsForRoad(
          pts,
          width,
          mood,
          rIdx,
          projectedRoads,
          routeLocal,
        );
        for (const lamp of lamps) group.add(lamp);
      }
    }
  }

  if (isLite) {
    // Flat pastel building footprints using 6 shared MeshBasicMaterials (zero extrusions/shadows/textures)
    const liteMats = OVERCOOKED_BUILDING_PALETTES.map(
      (pal) => new THREE.MeshBasicMaterial({ color: pal.wall, side: THREE.DoubleSide }),
    );
    for (let i = 0; i < cell.buildings.length; i += 1) {
      const b = cell.buildings[i];
      if (b.footprint.length < 3) continue;
      const localPts = b.footprint.map(([lat, lon]) =>
        projector.latLonToMeters(lat, lon),
      );
      const shape = polygonToShape(localPts);
      if (!shape) continue;

      const palIdx = Math.abs(b.paletteIdx) % OVERCOOKED_BUILDING_PALETTES.length;
      const geom = new THREE.ShapeGeometry(shape);
      const mesh = new THREE.Mesh(geom, liteMats[palIdx]);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = 0.12;
      mesh.castShadow = false;
      mesh.userData.isBuildingFootprint = true;
      group.add(mesh);
    }
    return group;
  }

  // Extruded Overcooked buildings across 6 warm palettes with facade window textures
  const roofMats = OVERCOOKED_BUILDING_PALETTES.map(
    (pal) => new THREE.MeshStandardMaterial({ color: pal.roof, roughness: 0.68 }),
  );
  const wallMats = OVERCOOKED_BUILDING_PALETTES.map((pal) =>
    createWindowEmissiveMaterial(pal.wall, mood),
  );

  for (let i = 0; i < cell.buildings.length; i += 1) {
    const b = cell.buildings[i];
    if (b.footprint.length < 3) continue;
    const localPts = b.footprint.map(([lat, lon]) =>
      projector.latLonToMeters(lat, lon),
    );
    const shape = polygonToShape(localPts);
    if (!shape) continue;

    const palIdx = Math.abs(b.paletteIdx) % OVERCOOKED_BUILDING_PALETTES.length;
    const height = Math.max(4, Math.min(42, b.heightM || 9));

    const extrudeGeom = new THREE.ExtrudeGeometry(shape, {
      depth: height,
      bevelEnabled: false,
    });
    const wallMesh = new THREE.Mesh(extrudeGeom, wallMats[palIdx]);
    wallMesh.rotation.x = -Math.PI / 2;
    wallMesh.position.y = 0;
    wallMesh.castShadow = true;
    wallMesh.receiveShadow = true;
    group.add(wallMesh);

    // Pitched/stepped Overcooked roof cap
    const capGeom = new THREE.ExtrudeGeometry(shape, {
      depth: 1.0,
      bevelEnabled: true,
      bevelThickness: 0.45,
      bevelSize: 0.55,
      bevelSegments: 1,
    });
    const roofMesh = new THREE.Mesh(capGeom, roofMats[palIdx]);
    roofMesh.rotation.x = -Math.PI / 2;
    roofMesh.position.y = height;
    roofMesh.castShadow = true;
    group.add(roofMesh);

    // Stepped upper crown for taller buildings
    if (height >= 7) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const pt of localPts) {
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.z < minZ) minZ = pt.z;
        if (pt.z > maxZ) maxZ = pt.z;
      }
      const spanX = (maxX - minX) * 0.52;
      const spanZ = (maxZ - minZ) * 0.52;
      if (spanX >= 2.2 && spanZ >= 2.2) {
        const crown = new THREE.Mesh(
          new THREE.BoxGeometry(spanX, 1.35, spanZ),
          roofMats[palIdx],
        );
        crown.position.set(
          (minX + maxX) * 0.5,
          height + 1.55,
          (minZ + maxZ) * 0.5,
        );
        crown.castShadow = true;
        group.add(crown);
      }
    }
  }

  return group;
}

/**
 * Recursively disposes geometries and materials inside a Three.js Object3D subtree.
 * Leaves shared cached canvas textures (`userData.shared === true`) intact.
 */
export function disposeObject3D(root: THREE.Object3D): void {
  const disposeMat = (m: THREE.Material) => {
    const std = m as THREE.MeshStandardMaterial;
    if (std.map && !std.map.userData?.shared) std.map.dispose();
    if (std.emissiveMap && std.emissiveMap !== std.map && !std.emissiveMap.userData?.shared) {
      std.emissiveMap.dispose();
    }
    m.dispose();
  };

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && typeof mesh.geometry.dispose === "function") {
      mesh.geometry.dispose();
    }
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      mat.forEach(disposeMat);
    } else if (mat && typeof mat.dispose === "function") {
      disposeMat(mat);
    }
  });
}
