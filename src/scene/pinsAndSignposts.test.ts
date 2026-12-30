import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { TripDetail, TripSummary } from "../types/ipc";
import {
  buildActiveRouteRibbon,
  buildWorldOverviewBoard,
  createColoredRibbonMesh,
} from "./pinsAndSignposts";
import { createLocalProjector } from "./projection";

function makeSampleTripDetail(): TripDetail {
  const summary: TripSummary = {
    id: "trip-1",
    index: 1,
    startLocalIso: "2026-01-01T10:00:00",
    endLocalIso: "2026-01-01T10:01:00",
    durationSec: 60,
    distanceKm: 0.4,
    maxSpeedKmh: 65,
    clipCount: 1,
    hasGps: true,
    overviewPath: [
      [-6.2, 106.8, 10],
      [-6.199, 106.801, 40],
      [-6.198, 106.802, 65],
      [-6.197, 106.803, 50],
    ],
  };

  return {
    summary,
    clips: [],
    gsensorSamples: [],
    medianGravity: 1,
    eventPins: [],
    gpsSamples: [
      { tSec: 0, lat: -6.2, lon: 106.8, speedKmh: 10, headingDeg: 45, valid: true },
      { tSec: 20, lat: -6.199, lon: 106.801, speedKmh: 40, headingDeg: 45, valid: true },
      { tSec: 40, lat: -6.198, lon: 106.802, speedKmh: 65, headingDeg: 45, valid: true },
      { tSec: 60, lat: -6.197, lon: 106.803, speedKmh: 50, headingDeg: 45, valid: true },
    ],
  };
}

describe("pinsAndSignposts ribbons", () => {
  it("test_active_route_ribbon_uses_mesh_quad_strip", () => {
    const detail = makeSampleTripDetail();
    const projector = createLocalProjector(-6.2, 106.8);
    const group = buildActiveRouteRibbon(detail, projector);

    const meshes: THREE.Mesh[] = [];
    const lineSegments: THREE.LineSegments[] = [];
    group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) meshes.push(obj);
      if (obj instanceof THREE.LineSegments) lineSegments.push(obj);
    });

    expect(lineSegments.length).toBe(0);
    expect(meshes.length).toBeGreaterThanOrEqual(1);
    expect(
      meshes.some((m) => {
        const pos = m.geometry.getAttribute("position");
        return m.geometry instanceof THREE.BufferGeometry && pos && pos.count >= 8;
      }),
    ).toBe(true);

    expect(typeof group.userData.updateProgress).toBe("function");
    const topRibbon = group.getObjectByName("active-route-top-ribbon") as THREE.Mesh;
    expect(topRibbon).toBeTruthy();
    const colorsBefore = new Float32Array(
      (topRibbon.geometry.getAttribute("color") as THREE.BufferAttribute).array as Float32Array,
    );
    group.userData.updateProgress(20);
    const colorsAfter = (
      topRibbon.geometry.getAttribute("color") as THREE.BufferAttribute
    ).array as Float32Array;
    // Driven segment (vertex 0) stays full brightness; upcoming segment (last vertex) dims.
    expect(colorsAfter[0]).toBeCloseTo(colorsBefore[0], 5);
    const lastIdx = colorsAfter.length - 1;
    expect(colorsAfter[lastIdx]).toBeLessThan(colorsBefore[lastIdx]);
  });

  it("buildWorldOverviewBoard uses quad-strip meshes and zero LineSegments", () => {
    const detail = makeSampleTripDetail();
    const group = buildWorldOverviewBoard([detail.summary], detail.summary.id);

    const lineSegments: THREE.LineSegments[] = [];
    let ribbonFound = false;
    group.traverse((obj) => {
      if (obj instanceof THREE.LineSegments) lineSegments.push(obj);
      if (obj instanceof THREE.Mesh && obj.name === "overview-route-ribbon") {
        ribbonFound = true;
      }
    });

    expect(lineSegments.length).toBe(0);
    expect(ribbonFound).toBe(true);
  });

  it("createColoredRibbonMesh creates double-sided transparent vertex-colored mesh", () => {
    const mesh = createColoredRibbonMesh(
      [
        { x: 0, z: 0, colorHex: 0xff0000 },
        { x: 10, z: 0, colorHex: 0x00ff00 },
        { x: 20, z: 5, colorHex: 0x0000ff },
      ],
      3.2,
      0.28,
    );
    const mat = mesh.material as THREE.MeshBasicMaterial;
    expect(mat.vertexColors).toBe(true);
    expect(mat.transparent).toBe(true);
    expect(mat.opacity).toBeCloseTo(0.92, 5);
    expect(mat.side).toBe(THREE.DoubleSide);
    expect(mesh.geometry.getAttribute("position").count).toBe(6);
  });
});
