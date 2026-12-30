import { describe, expect, it } from "vitest";
import type { OsmCellData } from "../types/ipc";
import { resolveLightingMood } from "./lightingAndTiltShift";
import { buildCellGroup, speedToRibbonColor } from "./osmDioramaBuilder";
import { createLocalProjector } from "./projection";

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
});
