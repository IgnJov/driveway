import { describe, expect, it } from "vitest";
import {
  computeSmoothedRoadSnap,
  formatRoadClassLabel,
  type ProjectedRoad,
  type SnapOffset,
} from "./roadSnap";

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
    let offset: SnapOffset = { x: 0, z: 0 };
    for (let i = 0; i < 20; i += 1) {
      offset = computeSmoothedRoadSnap(
        { x: 5, z: 1, headingRad: 0, hasGps: true },
        roads,
        offset,
        0.1,
      );
    }

    // Should snap laterally to x=0 with LHT offset (-2.2m left), NOT onto perpendicular road at z=0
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

    let offset: SnapOffset = { x: -4, z: 0 };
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
    let offset: SnapOffset = { x: 0, z: 0 };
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

  it("rejects opposite-direction motorway carriageway", () => {
    const roads: ProjectedRoad[] = [
      // Closer carriageway, but running South (+Z) while car heads North (-Z)
      {
        id: "mw-south",
        name: "Tol Jagorawi",
        roadClass: "motorway",
        widthM: 12,
        points: [
          { x: 1, z: -50 },
          { x: 1, z: 50 },
        ],
      },
      // Further carriageway, running North (-Z) matching car heading
      {
        id: "mw-north",
        name: "Tol Jagorawi",
        roadClass: "motorway",
        widthM: 12,
        points: [
          { x: 7, z: 50 },
          { x: 7, z: -50 },
        ],
      },
    ];

    let offset: SnapOffset = { x: 0, z: 0 };
    for (let i = 0; i < 20; i += 1) {
      offset = computeSmoothedRoadSnap(
        { x: 0, z: 0, headingRad: 0, hasGps: true, speedKmh: 80 },
        roads,
        offset,
        0.1,
      );
    }

    expect(offset.roadId).toBe("mw-north");
    expect(offset.x).toBeGreaterThan(6.5);
  });

  it("returns elevated Y and bridge metadata when snapped to a bridge", () => {
    const roads: ProjectedRoad[] = [
      {
        id: "bridge-1",
        name: "Flyover Antasari",
        roadClass: "primary",
        widthM: 10,
        isBridge: true,
        layer: 1,
        points: [
          { x: 0, z: 50 },
          { x: 0, z: -50 },
        ],
      },
    ];

    let offset: SnapOffset = { x: 0, z: 0 };
    for (let i = 0; i < 25; i += 1) {
      offset = computeSmoothedRoadSnap(
        { x: 0, z: 0, headingRad: 0, hasGps: true, speedKmh: 55 },
        roads,
        offset,
        0.1,
      );
    }

    expect(offset.isBridge).toBe(true);
    expect(offset.roadName).toBe("Flyover Antasari");
    expect(offset.y ?? 0).toBeGreaterThan(2.5);
  });

  it("applies Indonesia LHT lateral offset on wide two-way road but keeps motorway centered", () => {
    const primaryRoad: ProjectedRoad[] = [
      {
        id: "p1",
        roadClass: "primary",
        widthM: 10,
        points: [
          { x: 0, z: 50 },
          { x: 0, z: -50 },
        ],
      },
    ];
    const motorwayRoad: ProjectedRoad[] = [
      {
        id: "m1",
        roadClass: "motorway",
        widthM: 12,
        points: [
          { x: 0, z: 50 },
          { x: 0, z: -50 },
        ],
      },
    ];

    let primaryOffset: SnapOffset = { x: 0, z: 0 };
    let motorwayOffset: SnapOffset = { x: 0, z: 0 };
    for (let i = 0; i < 25; i += 1) {
      primaryOffset = computeSmoothedRoadSnap(
        { x: 0, z: 0, headingRad: 0, hasGps: true, speedKmh: 40 },
        primaryRoad,
        primaryOffset,
        0.1,
      );
      motorwayOffset = computeSmoothedRoadSnap(
        { x: 0, z: 0, headingRad: 0, hasGps: true, speedKmh: 80 },
        motorwayRoad,
        motorwayOffset,
        0.1,
      );
    }

    // Heading North: left side is negative X
    expect(primaryOffset.x).toBeLessThan(-2.0);
    expect(Math.abs(motorwayOffset.x)).toBeLessThan(0.1);
  });

  it("keeps carriageway hysteresis lock on prevOffset.roadId", () => {
    const roads: ProjectedRoad[] = [
      {
        id: "road-a",
        roadClass: "primary",
        widthM: 8,
        points: [
          { x: -2.6, z: 50 },
          { x: -2.6, z: -50 },
        ],
      },
      {
        id: "road-b",
        roadClass: "primary",
        widthM: 8,
        points: [
          { x: 1.5, z: 50 },
          { x: 1.5, z: -50 },
        ],
      },
    ];

    const snapped = computeSmoothedRoadSnap(
      { x: 0, z: 0, headingRad: 0, hasGps: true, speedKmh: 40 },
      roads,
      { x: 0, z: 0, roadId: "road-a" },
      0.1,
    );

    expect(snapped.roadId).toBe("road-a");
  });

  it("formats road class labels cleanly", () => {
    expect(formatRoadClassLabel("motorway")).toBe("Motorway");
    expect(formatRoadClassLabel("motorway_link")).toBe("Ramp");
    expect(formatRoadClassLabel("living_street")).toBe("Living street");
    expect(formatRoadClassLabel(null)).toBeNull();
  });
});
