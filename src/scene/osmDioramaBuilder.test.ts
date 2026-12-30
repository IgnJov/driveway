import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { OsmCellData } from "../types/ipc";
import { resolveLightingMood } from "./lightingAndTiltShift";
import {
  buildCellGroup,
  computeRoadElevationY,
  createFacadeWindowTexture,
  createMeadowGroundTexture,
  speedToRibbonColor,
} from "./osmDioramaBuilder";
import { createLocalProjector, getCorridorCells } from "./projection";

describe("osmDioramaBuilder and lighting", () => {
  it("test_speed_ribbon_color_ramp_and_lighting_hours", () => {
    expect(speedToRibbonColor(10)).toBe(0xf59e0b);
    expect(speedToRibbonColor(30)).toBe(0x10b981);
    expect(speedToRibbonColor(65)).toBe(0xef4444);

    expect(resolveLightingMood("auto", 12)).toBe("day");
    expect(resolveLightingMood("auto", 17.5)).toBe("sunset");
    expect(resolveLightingMood("auto", 22)).toBe("night");
    expect(resolveLightingMood("auto", 3)).toBe("night");
    expect(resolveLightingMood("day", 22)).toBe("day");
    expect(resolveLightingMood("night", 12)).toBe("night");
    expect(resolveLightingMood("sunset", 8)).toBe("sunset");
  });

  it("test_diorama_renders_procedural_fallback_when_cell_empty", () => {
    const projector = createLocalProjector(-6.131, 106.69);
    const cell: OsmCellData = {
      cellX: Math.floor(106.69 / 0.00675),
      cellY: Math.floor(-6.131 / 0.00675),
      offlineFallback: true,
      buildings: [],
      roads: [],
      waters: [],
      parks: [],
    };
    const fallbackRoutePts: [number, number][] = [
      [-6.1315, 106.6905],
      [-6.131, 106.691],
      [-6.1305, 106.6915],
    ];

    const group = buildCellGroup(cell, projector, fallbackRoutePts);
    expect(group.children.length).toBeGreaterThan(0);
    expect(group.userData.offlineFallback).toBe(true);
  });

  it("test_diorama_builds_curbed_roads_window_textures_and_streetlamps", () => {
    const projector = createLocalProjector(-6.131, 106.69);
    const cell: OsmCellData = {
      cellX: Math.floor(106.69 / 0.00675),
      cellY: Math.floor(-6.131 / 0.00675),
      offlineFallback: false,
      buildings: [
        {
          footprint: [
            [-6.1312, 106.6901],
            [-6.1312, 106.6903],
            [-6.131, 106.6903],
            [-6.131, 106.6901],
          ],
          heightM: 12,
          paletteIdx: 0,
        },
      ],
      roads: [
        {
          name: "Test Avenue",
          class: "primary",
          points: [
            [-6.131, 106.69],
            [-6.131, 106.6911], // ~120 m east-west
          ],
          widthM: 8,
        },
      ],
      waters: [],
      parks: [],
    };

    const group = buildCellGroup(cell, projector, [], "night");

    let hasCenterline = false;
    let streetlampCount = 0;
    group.traverse((obj) => {
      if (obj.userData.isCenterline === true && obj instanceof THREE.Mesh) {
        hasCenterline = true;
      }
      if (obj.userData.isStreetlamp === true) {
        streetlampCount += 1;
      }
    });

    expect(hasCenterline).toBe(true);
    expect(streetlampCount).toBeGreaterThanOrEqual(1);
    expect(group.userData.popStartSec).toBe(-1);

    const meadowTex = createMeadowGroundTexture("night");
    expect(meadowTex).toBeInstanceOf(THREE.CanvasTexture);
    expect(meadowTex.wrapS).toBe(THREE.RepeatWrapping);
    expect(meadowTex.userData.shared).toBe(true);
    expect(createMeadowGroundTexture("night")).toBe(meadowTex);

    const facadeTex = createFacadeWindowTexture(0xffe6cc, "night");
    expect(facadeTex).toBeInstanceOf(THREE.CanvasTexture);
    expect(facadeTex.userData.shared).toBe(true);
    expect(createFacadeWindowTexture(0xffe6cc, "night")).toBe(facadeTex);
  });

  it("test_diorama_lite_mode_skips_heavy_props", () => {
    const projector = createLocalProjector(-6.131, 106.69);
    const cell: OsmCellData = {
      cellX: Math.floor(106.69 / 0.00675),
      cellY: Math.floor(-6.131 / 0.00675),
      offlineFallback: false,
      buildings: [
        {
          footprint: [
            [-6.1312, 106.6901],
            [-6.1312, 106.6903],
            [-6.131, 106.6903],
            [-6.131, 106.6901],
          ],
          heightM: 12,
          paletteIdx: 0,
        },
      ],
      roads: [
        {
          name: "Test Avenue",
          class: "primary",
          points: [
            [-6.131, 106.69],
            [-6.131, 106.6911],
          ],
          widthM: 8,
        },
      ],
      waters: [],
      parks: [
        [
          [-6.1315, 106.6904],
          [-6.1315, 106.6906],
          [-6.1313, 106.6906],
          [-6.1313, 106.6904],
        ],
      ],
    };

    const group = buildCellGroup(cell, projector, [], "night", "lite");

    let streetlampCount = 0;
    let extrudeCount = 0;
    let flatBuildingCount = 0;

    group.traverse((obj) => {
      if (obj.userData.isStreetlamp === true) {
        streetlampCount += 1;
      }
      if (obj instanceof THREE.Mesh) {
        if (obj.geometry instanceof THREE.ExtrudeGeometry) {
          extrudeCount += 1;
        }
        if (
          obj.userData.isBuildingFootprint === true &&
          obj.geometry instanceof THREE.ShapeGeometry
        ) {
          flatBuildingCount += 1;
        }
      }
    });

    expect(streetlampCount).toBe(0);
    expect(extrudeCount).toBe(0);
    expect(flatBuildingCount).toBeGreaterThanOrEqual(1);
  });

  it("test_diorama_elevates_motorway_above_tunnel_and_omits_tunnel_centerline", () => {
    const projector = createLocalProjector(-6.131, 106.69);
    const cell: OsmCellData = {
      cellX: Math.floor(106.69 / 0.00675),
      cellY: Math.floor(-6.131 / 0.00675),
      offlineFallback: false,
      buildings: [],
      roads: [
        {
          name: "Tol Elevated",
          class: "motorway",
          points: [
            [-6.131, 106.69],
            [-6.131, 106.6911],
          ],
          widthM: 12,
          layer: 1,
          isBridge: true,
        },
        {
          name: "Underpass Jalan",
          class: "primary",
          points: [
            [-6.131, 106.69],
            [-6.131, 106.6911],
          ],
          widthM: 10,
          layer: -1,
          isTunnel: true,
        },
        {
          name: "Toll Ramp",
          class: "motorway_link",
          points: [
            [-6.131, 106.69],
            [-6.131, 106.6911],
          ],
          widthM: 12,
          layer: 0,
        },
      ],
      waters: [],
      parks: [],
    };

    expect(computeRoadElevationY(cell.roads[0])).toBeCloseTo(2.78, 5);
    expect(computeRoadElevationY({ class: "motorway", layer: 0 })).toBeCloseTo(0.18, 5);
    expect(computeRoadElevationY(cell.roads[2])).toBeCloseTo(0.14, 5);
    expect(computeRoadElevationY(cell.roads[1])).toBeCloseTo(0.03, 5);
    expect(computeRoadElevationY({ class: "primary" })).toBeCloseTo(0.08, 5);

    const group = buildCellGroup(cell, projector, [], "day");
    const roadGroups = group.children.filter(
      (child) => typeof child.userData.roadElevationY === "number",
    );
    expect(roadGroups).toHaveLength(3);

    const motorwayGroup = roadGroups.find((g) => g.userData.roadClass === "motorway")!;
    const tunnelGroup = roadGroups.find((g) => g.userData.isTunnel === true)!;
    const rampGroup = roadGroups.find((g) => g.userData.roadClass === "motorway_link")!;

    const getFirstMeshY = (obj: THREE.Object3D): number => {
      let found = NaN;
      obj.traverse((node) => {
        if (!Number.isNaN(found)) return;
        if (node instanceof THREE.Mesh) {
          const pos = node.geometry.getAttribute("position");
          if (pos && pos.count > 0) {
            found = pos.getY(0);
          }
        }
      });
      return found;
    };

    const motorwayY = getFirstMeshY(motorwayGroup);
    const tunnelY = getFirstMeshY(tunnelGroup);
    expect(motorwayY).toBeCloseTo(2.78, 1);
    expect(tunnelY).toBeLessThan(0.08);

    let tunnelHasCenterline = false;
    tunnelGroup.traverse((node) => {
      if (node.userData.isCenterline === true) {
        tunnelHasCenterline = true;
      }
    });
    expect(tunnelHasCenterline).toBe(false);

    let rampHasCenterline = false;
    rampGroup.traverse((node) => {
      if (node.userData.isCenterline === true) {
        rampHasCenterline = true;
      }
    });
    expect(rampHasCenterline).toBe(false);
  });

  it("test_corridor_cells_radius_zero_returns_single_cell", () => {
    expect(getCorridorCells(-6.13, 106.69, 0).length).toBe(1);
    expect(getCorridorCells(-6.13, 106.69, 1).length).toBe(9);
  });
});
