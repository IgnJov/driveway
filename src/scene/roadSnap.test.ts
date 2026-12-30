import { describe, expect, it } from "vitest";
import { computeSmoothedRoadSnap, type ProjectedRoad } from "./roadSnap";

describe("roadSnap", () => {
  it("snaps car heading North onto the nearest aligned carriageway instead of perpendicular cross-street", () => {
    const roads: ProjectedRoad[] = [
      // Parallel highway carriageway at x = 0 (running North-South)
      {
        widthM: 10,
        points: [
          { x: 0, z: 50 },
          { x: 0, z: -50 },
        ],
      },
      // Perpendicular overpass at z = 0 (closer to pose.x = 5, z = 1, but wrong heading!)
      {
        widthM: 8,
        points: [
          { x: -30, z: 0 },
          { x: 30, z: 0 },
        ],
      },
    ];

    // Car is at x=5, z=1 heading North (headingRad = 0)
    let offset = { x: 0, z: 0 };
    for (let i = 0; i < 20; i += 1) {
      offset = computeSmoothedRoadSnap(
        { x: 5, z: 1, headingRad: 0, hasGps: true },
        roads,
        offset,
        0.1,
      );
    }

    // Should snap laterally to x=0 (offset.x ≈ -5), NOT onto the perpendicular road at z=0
    expect(offset.x).toBeLessThan(-4.5);
    expect(Math.abs(offset.z)).toBeLessThan(0.5);
  });

  it("releases smoothly back to zero offset when far off-road (>16 m)", () => {
    const roads: ProjectedRoad[] = [
      {
        widthM: 8,
        points: [
          { x: 0, z: 50 },
          { x: 0, z: -50 },
        ],
      },
    ];

    let offset = { x: -4, z: 0 };
    for (let i = 0; i < 20; i += 1) {
      offset = computeSmoothedRoadSnap(
        { x: 30, z: 0, headingRad: 0, hasGps: true },
        roads,
        offset,
        0.1,
      );
    }

    expect(Math.abs(offset.x)).toBeLessThan(0.1);
  });

  it("test_road_snap_prefers_motorway_over_frontage_at_highway_speed", () => {
    const roads: ProjectedRoad[] = [
      {
        widthM: 8,
        roadClass: "trunk",
        points: [
          { x: 50, z: 3 },
          { x: -50, z: 3 },
        ],
      },
      {
        widthM: 12,
        roadClass: "motorway",
        points: [
          { x: 50, z: -6 },
          { x: -50, z: -6 },
        ],
      },
    ];

    // Car at (0, 0) moving West (-PI/2) at 74 km/h
    let offset = { x: 0, z: 0 };
    for (let i = 0; i < 20; i += 1) {
      offset = computeSmoothedRoadSnap(
        { x: 0, z: 0, headingRad: -Math.PI / 2, hasGps: true, speedKmh: 74 },
        roads,
        offset,
        0.1,
      );
    }

    // Should pull toward motorway at z = -6 (negative Z), not trunk frontage at z = 3
    expect(offset.z).toBeLessThan(-5.5);
  });
});
