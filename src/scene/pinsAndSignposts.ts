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

/**
 * Glowing speed-colored route ribbon for the active trip.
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
  if (pts.length < 2) return group;

  const stride = pts.length > 1200 ? Math.ceil(pts.length / 1200) : 1;
  const positions: number[] = [];
  const colors: number[] = [];
  const color = new THREE.Color();

  for (let i = 0; i < pts.length - stride; i += stride) {
    const a = pts[i];
    const b = pts[Math.min(pts.length - 1, i + stride)];
    const pa = projector.latLonToMeters(a.lat, a.lon);
    const pb = projector.latLonToMeters(b.lat, b.lon);

    positions.push(pa.x, 0.32, pa.z, pb.x, 0.32, pb.z);
    color.setHex(speedToRibbonColor((a.speedKmh + b.speedKmh) * 0.5));
    colors.push(color.r, color.g, color.b, color.r, color.g, color.b);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));

  const mat = new THREE.LineBasicMaterial({
    vertexColors: true,
    linewidth: 2,
    transparent: true,
    opacity: 0.92,
  });
  group.add(new THREE.LineSegments(geom, mat));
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
      const positions: number[] = [];
      const colors: number[] = [];
      const c = new THREE.Color();
      for (let i = 0; i < pts.length - 1; i += 1) {
        const a = pts[i];
        const b = pts[i + 1];
        positions.push(a.x * scale, isActive ? 1.8 : 1.0, a.z * scale);
        positions.push(b.x * scale, isActive ? 1.8 : 1.0, b.z * scale);
        c.setHex(isActive ? 0xffe047 : speedToRibbonColor((a.speed + b.speed) * 0.5));
        colors.push(c.r, c.g, c.b, c.r, c.g, c.b);
      }
      const geom = new THREE.BufferGeometry();
      geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      geom.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
      const line = new THREE.LineSegments(
        geom,
        new THREE.LineBasicMaterial({ vertexColors: true }),
      );
      group.add(line);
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
