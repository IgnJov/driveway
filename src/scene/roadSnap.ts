import type { CarPoseState } from "./carPhysics";
import { computeRoadElevationY } from "./osmDioramaBuilder";
import type { LocalPoint } from "./projection";

export interface ProjectedRoad {
  id?: string;
  name?: string | null;
  points: LocalPoint[];
  widthM: number;
  roadClass?: string;
  isBridge?: boolean;
  isTunnel?: boolean;
  layer?: number;
}

export interface SnapOffset {
  x: number;
  z: number;
  y?: number;
  roadId?: string | null;
  roadName?: string | null;
  roadClass?: string | null;
  isBridge?: boolean;
  isTunnel?: boolean;
}

const MAX_SNAP_DIST_M = 16;
const MIN_HEADING_COS = 0.65; // ~49 deg alignment tolerance
const DEFAULT_ROAD_Y = 0.08;

const ROAD_CLASS_LABELS: Record<string, string> = {
  motorway: "Motorway",
  motorway_link: "Ramp",
  trunk: "Trunk",
  primary: "Primary",
  secondary: "Secondary",
  tertiary: "Tertiary",
  residential: "Residential",
  service: "Service",
};

/**
 * Formats an OSM road class key into a concise HUD label.
 */
export function formatRoadClassLabel(roadClass: string | null | undefined): string | null {
  if (!roadClass) return null;
  const trimmed = roadClass.trim().toLowerCase();
  if (!trimmed) return null;
  if (ROAD_CLASS_LABELS[trimmed]) return ROAD_CLASS_LABELS[trimmed];
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1).replace(/_/g, " ");
}

function isOneWayMotorway(roadClass: string | undefined): boolean {
  return roadClass === "motorway" || roadClass === "motorway_link";
}

/**
 * Finds the closest heading-aligned OSM road centerline point within `MAX_SNAP_DIST_M`
 * and returns a smoothly damped snap offset, elevation `y`, and matched road context.
 */
export function computeSmoothedRoadSnap(
  pose: Pick<CarPoseState, "x" | "z" | "headingRad" | "hasGps"> & { speedKmh?: number },
  roads: ProjectedRoad[],
  prevOffset: SnapOffset,
  dtSec: number,
): SnapOffset {
  let targetX = 0;
  let targetZ = 0;
  let targetY = DEFAULT_ROAD_Y;
  let bestRoad: ProjectedRoad | null = null;

  if (pose.hasGps && roads.length > 0) {
    // Car forward vector in local meters (headingRad = 0 -> North (-Z), PI/2 -> East (+X))
    const fwdX = Math.sin(pose.headingRad);
    const fwdZ = -Math.cos(pose.headingRad);
    // Indonesia LHT left normal relative to forward vector (heading North (0,-1) -> West (-1,0))
    const leftX = fwdZ;
    const leftZ = -fwdX;

    let bestScore = Infinity;
    let bestDx = 0;
    let bestDz = 0;

    for (const road of roads) {
      const pts = road.points;
      const oneWay = isOneWayMotorway(road.roadClass);

      for (let i = 0; i < pts.length - 1; i += 1) {
        const a = pts[i];
        const b = pts[i + 1];
        const vx = b.x - a.x;
        const vz = b.z - a.z;
        const lenSq = vx * vx + vz * vz;
        if (lenSq < 1e-4) continue;

        const len = Math.sqrt(lenSq);
        const dirX = vx / len;
        const dirZ = vz / len;

        // Reject opposite-direction carriageways on divided motorways
        const signedDot = fwdX * dirX + fwdZ * dirZ;
        const align = oneWay ? signedDot : Math.abs(signedDot);
        if (align < MIN_HEADING_COS) continue;

        const t = Math.max(
          0,
          Math.min(1, ((pose.x - a.x) * vx + (pose.z - a.z) * vz) / lenSq),
        );
        const projX = a.x + t * vx;
        const projZ = a.z + t * vz;
        const dx = projX - pose.x;
        const dz = projZ - pose.z;
        const dist = Math.hypot(dx, dz);

        if (dist > MAX_SNAP_DIST_M) continue;

        let score = dist + (1 - align) * 8;
        if (road.id && prevOffset.roadId && road.id === prevOffset.roadId) {
          score -= 2.0;
        }
        if ((pose.speedKmh ?? 0) >= 50) {
          if (oneWay) {
            score -= 5.0;
          } else if (
            road.isTunnel ||
            road.roadClass === "residential" ||
            road.roadClass === "service" ||
            road.roadClass === "living_street"
          ) {
            score += 8.0;
          }
        }
        if (score < bestScore) {
          bestScore = score;
          bestDx = dx;
          bestDz = dz;
          bestRoad = road;
        }
      }
    }

    if (bestScore < Infinity && bestRoad) {
      const applyLhtOffset = !isOneWayMotorway(bestRoad.roadClass) && bestRoad.widthM >= 7.5;
      const laneOffset = applyLhtOffset ? Math.min(2.2, bestRoad.widthM * 0.22) : 0;
      targetX = bestDx + leftX * laneOffset;
      targetZ = bestDz + leftZ * laneOffset;
      targetY = computeRoadElevationY({
        class: bestRoad.roadClass ?? "unclassified",
        layer: bestRoad.layer,
        isBridge: bestRoad.isBridge,
        isTunnel: bestRoad.isTunnel,
      });
    }
  }

  const alpha = 1 - Math.exp(-Math.max(0.001, dtSec) * 6);
  const prevY = prevOffset.y ?? DEFAULT_ROAD_Y;
  return {
    x: prevOffset.x + (targetX - prevOffset.x) * alpha,
    z: prevOffset.z + (targetZ - prevOffset.z) * alpha,
    y: prevY + (targetY - prevY) * alpha,
    roadId: bestRoad?.id ?? null,
    roadName: bestRoad?.name ?? null,
    roadClass: bestRoad?.roadClass ?? null,
    isBridge: Boolean(bestRoad?.isBridge),
    isTunnel: Boolean(bestRoad?.isTunnel),
  };
}
