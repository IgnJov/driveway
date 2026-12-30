import type { CarPoseState } from "./carPhysics";
import type { LocalPoint } from "./projection";

export interface ProjectedRoad {
  points: LocalPoint[];
  widthM: number;
  roadClass?: string;
  isTunnel?: boolean;
  layer?: number;
}

export interface SnapOffset {
  x: number;
  z: number;
}

const MAX_SNAP_DIST_M = 16;
const MIN_HEADING_COS = 0.65; // ~49 deg alignment tolerance (bi-directional)

/**
 * Finds the closest heading-aligned OSM road centerline point within `MAX_SNAP_DIST_M`
 * and returns a smoothly damped lateral snap offset so raw GPS jitter (±3–8 m) keeps
 * the Overcooked car riding cleanly on the road instead of hitting medians/adjacent lanes.
 */
export function computeSmoothedRoadSnap(
  pose: Pick<CarPoseState, "x" | "z" | "headingRad" | "hasGps"> & { speedKmh?: number },
  roads: ProjectedRoad[],
  prevOffset: SnapOffset,
  dtSec: number,
): SnapOffset {
  let targetX = 0;
  let targetZ = 0;

  if (pose.hasGps && roads.length > 0) {
    // Car forward vector in local meters (headingRad = 0 -> North (-Z), PI/2 -> East (+X))
    const fwdX = Math.sin(pose.headingRad);
    const fwdZ = -Math.cos(pose.headingRad);

    let bestScore = Infinity;
    let bestDx = 0;
    let bestDz = 0;

    for (const road of roads) {
      const pts = road.points;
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

        // Heading alignment (abs dot handles two-way roads and opposite-digitized OSM ways)
        const align = Math.abs(fwdX * dirX + fwdZ * dirZ);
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
        if ((pose.speedKmh ?? 0) >= 50) {
          if (road.roadClass === "motorway" || road.roadClass === "motorway_link") {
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
        }
      }
    }

    if (bestScore < Infinity) {
      targetX = bestDx;
      targetZ = bestDz;
    }
  }

  const alpha = 1 - Math.exp(-Math.max(0.001, dtSec) * 6);
  return {
    x: prevOffset.x + (targetX - prevOffset.x) * alpha,
    z: prevOffset.z + (targetZ - prevOffset.z) * alpha,
  };
}
