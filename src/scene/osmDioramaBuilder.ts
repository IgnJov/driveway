import * as THREE from "three";
import type { OsmCellData } from "../types/ipc";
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

function createWindowEmissiveMaterial(
  color: number,
  mood: LightingMood,
): THREE.MeshStandardMaterial {
  const p = MOOD_PALETTES[mood];
  return new THREE.MeshStandardMaterial({
    color,
    roughness: 0.72,
    metalness: 0.04,
    emissive: mood === "day" ? 0x000000 : p.windowEmissive,
    emissiveIntensity: mood === "day" ? 0 : p.windowEmissiveIntensity * 0.28,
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

function buildRoadRibbon(
  points: LocalPoint[],
  widthM: number,
  yOffset: number,
  color: number,
  borderColor?: number,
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

function buildWindowStrip(
  cx: number,
  cz: number,
  w: number,
  d: number,
  h: number,
  mood: LightingMood,
): THREE.Mesh | null {
  if (mood === "day" || h < 5) return null;
  const p = MOOD_PALETTES[mood];
  const geom = new THREE.BoxGeometry(w * 1.03, 0.7, d * 1.03);
  const mat = new THREE.MeshStandardMaterial({
    color: p.windowEmissive,
    emissive: p.windowEmissive,
    emissiveIntensity: p.windowEmissiveIntensity,
    roughness: 0.3,
  });
  const band = new THREE.Mesh(geom, mat);
  band.position.set(cx, h * 0.58, cz);
  return band;
}

function buildProceduralFallbackContent(
  group: THREE.Group,
  cell: OsmCellData,
  projector: LocalProjector,
  fallbackRoutePts: [number, number][],
  mood: LightingMood,
): void {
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
    group.add(buildRoadRibbon(routeLocal, 7.5, 0.08, 0x3b404e, 0xf5ebd6));
  }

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
        const h = 7 + seed * 14;

        const body = new THREE.Mesh(
          new THREE.BoxGeometry(w, h, d),
          createWindowEmissiveMaterial(pal.wall, mood),
        );
        body.position.set(x, h * 0.5, z);
        body.castShadow = true;
        body.receiveShadow = true;
        group.add(body);

        const roof = new THREE.Mesh(
          new THREE.BoxGeometry(w + 1.4, 1.3, d + 1.4),
          new THREE.MeshStandardMaterial({ color: pal.roof, roughness: 0.65 }),
        );
        roof.position.set(x, h + 0.65, z);
        roof.castShadow = true;
        group.add(roof);

        const winBand = buildWindowStrip(x, z, w, d, h, mood);
        if (winBand) group.add(winBand);
        placed += 1;
      } else {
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
 */
export function buildCellGroup(
  cell: OsmCellData,
  projector: LocalProjector,
  fallbackRoutePts: [number, number][] = [],
  mood: LightingMood = "day",
): THREE.Group {
  const group = new THREE.Group();
  group.name = `osm-cell-${cell.cellX}-${cell.cellY}`;
  group.userData.offlineFallback = cell.offlineFallback;

  const isEmpty =
    cell.buildings.length === 0 &&
    cell.roads.length === 0 &&
    cell.waters.length === 0 &&
    cell.parks.length === 0;

  if (cell.offlineFallback || isEmpty) {
    buildProceduralFallbackContent(group, cell, projector, fallbackRoutePts, mood);
    return group;
  }

  // Water canals (stylized teal)
  const waterMat = new THREE.MeshStandardMaterial({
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
      group.add(buildRoadRibbon(localPts, 8, 0.03, 0x3ec1c9));
    }
  }

  // Parks with puffy low-poly trees
  const parkMat = new THREE.MeshStandardMaterial({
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
    mesh.receiveShadow = true;
    group.add(mesh);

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

  // Cream-bordered charcoal roads
  for (const road of cell.roads) {
    const localPts = road.points.map(([lat, lon]) =>
      projector.latLonToMeters(lat, lon),
    );
    const width = Math.max(4.5, Math.min(18, road.widthM || 7.5));
    group.add(buildRoadRibbon(localPts, width, 0.08, 0x3b404e, 0xf5ebd6));
  }

  // Extruded Overcooked buildings across 6 warm palettes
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

    // Pitched/stepped roof cap
    const capGeom = new THREE.ExtrudeGeometry(shape, {
      depth: 1.15,
      bevelEnabled: true,
      bevelThickness: 0.45,
      bevelSize: 0.45,
      bevelSegments: 1,
    });
    const roofMesh = new THREE.Mesh(capGeom, roofMats[palIdx]);
    roofMesh.rotation.x = -Math.PI / 2;
    roofMesh.position.y = height;
    roofMesh.castShadow = true;
    group.add(roofMesh);

    if (mood !== "day" && height >= 6) {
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
      const winBand = buildWindowStrip(
        (minX + maxX) * 0.5,
        (minZ + maxZ) * 0.5,
        maxX - minX,
        maxZ - minZ,
        height,
        mood,
      );
      if (winBand) group.add(winBand);
    }
  }

  return group;
}

/**
 * Recursively disposes geometries and materials inside a Three.js Object3D subtree.
 */
export function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && typeof mesh.geometry.dispose === "function") {
      mesh.geometry.dispose();
    }
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      mat.forEach((m) => m.dispose());
    } else if (mat && typeof mat.dispose === "function") {
      mat.dispose();
    }
  });
}
