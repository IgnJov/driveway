import * as THREE from "three";
import type { EventPin, OsmRoad, TripDetail, TripSummary } from "../types/ipc";
import { speedToRibbonColor } from "./osmDioramaBuilder";
import { createLocalProjector, type LocalProjector } from "./projection";

function createTextBadgeSprite(
  text: string,
  bgColor: string,
  fgColor: string,
  borderColor: string,
  widthPx = 256,
  heightPx = 80,
): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const r = 14;
    ctx.clearRect(0, 0, widthPx, heightPx);
    ctx.fillStyle = bgColor;
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(r, 6);
    ctx.lineTo(widthPx - r, 6);
    ctx.quadraticCurveTo(widthPx - 6, 6, widthPx - 6, r);
    ctx.lineTo(widthPx - 6, heightPx - r);
    ctx.quadraticCurveTo(widthPx - 6, heightPx - 6, widthPx - r, heightPx - 6);
    ctx.lineTo(r, heightPx - 6);
    ctx.quadraticCurveTo(6, heightPx - 6, 6, heightPx - r);
    ctx.lineTo(6, r);
    ctx.quadraticCurveTo(6, 6, r, 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = fgColor;
    ctx.font = "700 28px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const clipped = text.length > 18 ? `${text.slice(0, 17)}…` : text;
    ctx.fillText(clipped, widthPx / 2, heightPx / 2 + 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(widthPx / 28, heightPx / 28, 1);
  return sprite;
}

export interface ColoredRibbonPoint {
  x: number;
  z: number;
  colorHex: number;
}

/**
 * Shared 3D quad-strip ribbon helper (avoids Windows WebGL2 1px LineSegments limit).
 */
export function createColoredRibbonMesh(
  pts: ColoredRibbonPoint[],
  widthM: number,
  y: number,
): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
  });

  if (pts.length < 2) {
    return new THREE.Mesh(new THREE.BufferGeometry(), mat);
  }

  const halfW = widthM * 0.5;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const color = new THREE.Color();
  let lastNx = 1;
  let lastNz = 0;

  for (let i = 0; i < pts.length; i += 1) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dz);

    let nx = lastNx;
    let nz = lastNz;
    if (len > 1e-6) {
      nx = -dz / len;
      nz = dx / len;
      lastNx = nx;
      lastNz = nz;
    }

    const p = pts[i];
    positions.push(
      p.x + nx * halfW,
      y,
      p.z + nz * halfW,
      p.x - nx * halfW,
      y,
      p.z - nz * halfW,
    );

    color.setHex(p.colorHex);
    colors.push(color.r, color.g, color.b, color.r, color.g, color.b);

    if (i < pts.length - 1) {
      const base = i * 2;
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();

  return new THREE.Mesh(geom, mat);
}

/**
 * Returns the timestamp of the nearest ribbon vertex to `(x, z)`, or `null` if empty.
 */
export function findNearestRibbonTime(
  pts: Array<{ x: number; z: number; tSec: number }>,
  x: number,
  z: number,
): number | null {
  if (pts.length === 0) return null;
  let bestDistSq = Infinity;
  let bestTime = pts[0].tSec;
  for (let i = 0; i < pts.length; i += 1) {
    const dx = pts[i].x - x;
    const dz = pts[i].z - z;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestTime = pts[i].tSec;
    }
  }
  return bestTime;
}

/**
 * Glowing speed-colored 3D quad-strip route ribbon for the active trip.
 * Exposes `group.userData.updateProgress(tSec: number)` to dim upcoming segments
 * and `group.userData.findNearestTimeSec(x: number, z: number)` for click-to-seek.
 */
export function buildActiveRouteRibbon(
  detail: TripDetail,
  projector: LocalProjector,
): THREE.Group {
  const group = new THREE.Group();
  group.name = "active-route-ribbon";

  const pts = detail.gpsSamples.filter(
    (s) => s.valid && !(s.lat === 0 && s.lon === 0),
  );
  if (pts.length < 2) {
    group.userData.updateProgress = (_tSec: number) => {};
    group.userData.findNearestTimeSec = (_x: number, _z: number) => null;
    return group;
  }

  const stride = pts.length > 1200 ? Math.ceil(pts.length / 1200) : 1;
  const ribbonPts: Array<ColoredRibbonPoint & { tSec: number }> = [];

  for (let i = 0; i < pts.length; i += stride) {
    const s = pts[i];
    const p = projector.latLonToMeters(s.lat, s.lon);
    ribbonPts.push({
      x: p.x,
      z: p.z,
      colorHex: speedToRibbonColor(s.speedKmh),
      tSec: s.tSec,
    });
  }
  const lastSample = pts[pts.length - 1];
  if (ribbonPts[ribbonPts.length - 1].tSec !== lastSample.tSec) {
    const p = projector.latLonToMeters(lastSample.lat, lastSample.lon);
    ribbonPts.push({
      x: p.x,
      z: p.z,
      colorHex: speedToRibbonColor(lastSample.speedKmh),
      tSec: lastSample.tSec,
    });
  }

  const darkBorder = createColoredRibbonMesh(
    ribbonPts.map((p) => ({ x: p.x, z: p.z, colorHex: 0x1f2430 })),
    4.6,
    0.22,
  );
  darkBorder.name = "active-route-dark-border";
  (darkBorder.material as THREE.MeshBasicMaterial).opacity = 0.72;
  group.add(darkBorder);

  const creamBorder = createColoredRibbonMesh(
    ribbonPts.map((p) => ({ x: p.x, z: p.z, colorHex: 0xfaf0dc })),
    4.0,
    0.25,
  );
  creamBorder.name = "active-route-cream-border";
  creamBorder.userData.isRouteRibbon = true;
  (creamBorder.material as THREE.MeshBasicMaterial).opacity = 0.85;
  group.add(creamBorder);

  const topRibbon = createColoredRibbonMesh(ribbonPts, 3.2, 0.28);
  topRibbon.name = "active-route-top-ribbon";
  topRibbon.userData.isRouteRibbon = true;
  group.add(topRibbon);

  group.userData.findNearestTimeSec = (x: number, z: number) =>
    findNearestRibbonTime(ribbonPts, x, z);

  const colorAttr = topRibbon.geometry.getAttribute(
    "color",
  ) as THREE.BufferAttribute;
  const baseColors = new Float32Array(colorAttr.array as Float32Array);
  let lastSplitIdx = -2;

  group.userData.updateProgress = (tSec: number) => {
    let splitIdx = -1;
    for (let i = 0; i < ribbonPts.length; i += 1) {
      if (ribbonPts[i].tSec <= tSec) {
        splitIdx = i;
      } else {
        break;
      }
    }
    if (splitIdx === lastSplitIdx) return;
    lastSplitIdx = splitIdx;

    const arr = colorAttr.array as Float32Array;
    for (let i = 0; i < ribbonPts.length; i += 1) {
      const dim = i <= splitIdx ? 1.0 : 0.52;
      const offset = i * 6;
      arr[offset] = baseColors[offset] * dim;
      arr[offset + 1] = baseColors[offset + 1] * dim;
      arr[offset + 2] = baseColors[offset + 2] * dim;
      arr[offset + 3] = baseColors[offset + 3] * dim;
      arr[offset + 4] = baseColors[offset + 4] * dim;
      arr[offset + 5] = baseColors[offset + 5] * dim;
    }
    colorAttr.needsUpdate = true;
  };

  return group;
}

/**
 * Bouncing 3D EventPin flags along the active trip.
 * Stores `userData.eventPin` on the hit mesh so raycasting can hover/click.
 */
export function buildEventPinsGroup(
  eventPins: EventPin[],
  projector: LocalProjector,
): THREE.Group {
  const group = new THREE.Group();
  group.name = "event-pins";

  const poleMat = new THREE.MeshStandardMaterial({ color: 0xf4ead5, roughness: 0.6 });
  const flagMat = new THREE.MeshStandardMaterial({
    color: 0xff6b35,
    emissive: 0xff6b35,
    emissiveIntensity: 0.25,
    roughness: 0.4,
  });
  const baseMat = new THREE.MeshStandardMaterial({ color: 0x2d3142, roughness: 0.7 });

  for (const pin of eventPins) {
    if (pin.lat === null || pin.lon === null) continue;
    const pt = projector.latLonToMeters(pin.lat, pin.lon);

    const pinGroup = new THREE.Group();
    pinGroup.position.set(pt.x, 0.2, pt.z);
    pinGroup.userData.eventPin = pin;
    pinGroup.userData.phase = pin.tSec * 0.37;

    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.1, 0.35, 10), baseMat);
    base.position.y = 0.18;
    pinGroup.add(base);

    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 5.2, 6), poleMat);
    pole.position.y = 2.6;
    pole.castShadow = true;
    pinGroup.add(pole);

    const flag = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.65, 0.24), flagMat);
    flag.position.set(1.3, 4.3, 0);
    flag.castShadow = true;
    flag.userData.eventPin = pin;
    pinGroup.add(flag);

    const hitSphere = new THREE.Mesh(
      new THREE.SphereGeometry(2.6, 8, 8),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitSphere.position.y = 3.8;
    hitSphere.userData.eventPin = pin;
    pinGroup.add(hitSphere);

    group.add(pinGroup);
  }

  return group;
}

/**
 * Wooden street-name signposts sourced from OSM `road.name`.
 * Distance-culled in the render loop so only nearby labels stay visible.
 */
export function buildStreetSignpostsGroup(
  roads: OsmRoad[],
  projector: LocalProjector,
  existingNames: Set<string>,
): THREE.Group {
  const group = new THREE.Group();
  group.name = "street-signposts";

  const postMat = new THREE.MeshStandardMaterial({ color: 0x7a4f2b, roughness: 0.9 });

  for (const road of roads) {
    const cleanName = road.name?.trim();
    if (!cleanName || existingNames.has(cleanName) || road.points.length < 2) continue;
    existingNames.add(cleanName);

    const mid = road.points[Math.floor(road.points.length / 2)];
    const pt = projector.latLonToMeters(mid[0], mid[1]);

    const signGroup = new THREE.Group();
    signGroup.position.set(pt.x + 5, 0, pt.z + 5);

    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 4.5, 6), postMat);
    post.position.y = 2.25;
    signGroup.add(post);

    const badge = createTextBadgeSprite(cleanName, "#5b3b24", "#fff6e5", "#d8b48c", 280, 66);
    badge.position.set(0, 5.4, 0);
    badge.scale.set(11, 2.6, 1);
    signGroup.add(badge);

    group.add(signGroup);
  }

  return group;
}

/**
 * Lightweight World Overview regional board showing all trips' glowing paths
 * and clickable numbered Overcooked stage flags (`Trip 1`..`Trip N`).
 * No city buildings are streamed in overview mode.
 */
export function buildWorldOverviewBoard(
  allTrips: TripSummary[],
  activeTripId: string | null,
): THREE.Group {
  const group = new THREE.Group();
  group.name = "world-overview-board";

  // Find average origin across all trips that have overviewPath points
  let sumLat = 0;
  let sumLon = 0;
  let count = 0;
  for (const trip of allTrips) {
    const first = trip.overviewPath[0];
    if (first) {
      sumLat += first[0];
      sumLon += first[1];
      count += 1;
    }
  }
  const originLat = count > 0 ? sumLat / count : -6.2;
  const originLon = count > 0 ? sumLon / count : 106.8;
  const proj = createLocalProjector(originLat, originLon);

  // Subtle regional tabletop board
  const board = new THREE.Mesh(
    new THREE.CylinderGeometry(180, 185, 4, 48),
    new THREE.MeshStandardMaterial({ color: 0x3b6e65, roughness: 0.92 }),
  );
  board.position.y = -2.2;
  board.receiveShadow = true;
  group.add(board);

  // Scale regional coords so all trips fit comfortably on the board
  let maxRadius = 1;
  const projectedTrips = allTrips.map((trip) => {
    const pts = trip.overviewPath.map(([lat, lon, speed]) => {
      const m = proj.latLonToMeters(lat, lon);
      const r = Math.hypot(m.x, m.z);
      if (r > maxRadius) maxRadius = r;
      return { x: m.x, z: m.z, speed };
    });
    return { trip, pts };
  });

  const scale = maxRadius > 1 ? 130 / maxRadius : 1;

  projectedTrips.forEach(({ trip, pts }, idx) => {
    const isActive = trip.id === activeTripId;
    if (pts.length >= 2) {
      const ribbonPts: ColoredRibbonPoint[] = pts.map((p) => ({
        x: p.x * scale,
        z: p.z * scale,
        colorHex: isActive ? 0xffe047 : speedToRibbonColor(p.speed),
      }));
      const ribbon = createColoredRibbonMesh(
        ribbonPts,
        2.6,
        isActive ? 1.8 : 1.0,
      );
      ribbon.name = "overview-route-ribbon";
      group.add(ribbon);
    }

    // Numbered Overcooked stage flag
    const anchor = pts[0] ?? {
      x: Math.cos((idx / Math.max(1, allTrips.length)) * Math.PI * 2) * 55,
      z: Math.sin((idx / Math.max(1, allTrips.length)) * Math.PI * 2) * 55,
    };
    const fx = pts[0] ? anchor.x * scale : anchor.x;
    const fz = pts[0] ? anchor.z * scale : anchor.z;

    const flagGroup = new THREE.Group();
    flagGroup.position.set(fx, 0, fz);
    flagGroup.userData.tripId = trip.id;

    const pad = new THREE.Mesh(
      new THREE.CylinderGeometry(7.5, 8.5, 1.8, 18),
      new THREE.MeshStandardMaterial({
        color: isActive ? 0xffd166 : 0xf4ead5,
        roughness: 0.55,
      }),
    );
    pad.position.y = 0.9;
    pad.userData.tripId = trip.id;
    flagGroup.add(pad);

    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.55, 0.55, 16, 8),
      new THREE.MeshStandardMaterial({ color: 0xfff3e0, roughness: 0.6 }),
    );
    pole.position.y = 9;
    flagGroup.add(pole);

    const label = createTextBadgeSprite(
      `Trip ${trip.index || idx + 1}`,
      isActive ? "#e63946" : "#264653",
      "#fffdf7",
      isActive ? "#ffe047" : "#f4ead5",
      180,
      64,
    );
    label.position.set(0, 21, 0);
    label.scale.set(20, 7.2, 1);
    label.userData.tripId = trip.id;
    flagGroup.add(label);

    group.add(flagGroup);
  });

  return group;
}
