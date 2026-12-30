import { describe, expect, it } from "vitest";
import { CELL_DEG, createLocalProjector, getCorridorCells } from "./projection";

describe("projection", () => {
  it("test_local_projector_and_corridor_cells", () => {
    const originLat = -6.131;
    const originLon = 106.69;
    const projector = createLocalProjector(originLat, originLon);

    const originMeters = projector.latLonToMeters(originLat, originLon);
    expect(originMeters.x).toBeCloseTo(0, 5);
    expect(originMeters.z).toBeCloseTo(0, 5);

    // Moving north decreases Z in Three.js (east is +X, south is +Z)
    const north = projector.latLonToMeters(originLat + 0.001, originLon);
    expect(north.x).toBeCloseTo(0, 3);
    expect(north.z).toBeLessThan(-100);
    expect(north.z).toBeGreaterThan(-120);

    // Moving east increases X
    const east = projector.latLonToMeters(originLat, originLon + 0.001);
    expect(east.x).toBeGreaterThan(100);
    expect(east.x).toBeLessThan(120);
    expect(east.z).toBeCloseTo(0, 3);

    expect(CELL_DEG).toBeCloseTo(0.00675, 6);

    const cells = getCorridorCells(originLat, originLon);
    expect(cells).toHaveLength(9);

    const uniqueKeys = new Set(cells.map((c) => `${c.cellX},${c.cellY}`));
    expect(uniqueKeys.size).toBe(9);

    const centerX = Math.floor(originLon / CELL_DEG);
    const centerY = Math.floor(originLat / CELL_DEG);
    expect(uniqueKeys.has(`${centerX},${centerY}`)).toBe(true);
    expect(uniqueKeys.has(`${centerX - 1},${centerY - 1}`)).toBe(true);
    expect(uniqueKeys.has(`${centerX + 1},${centerY + 1}`)).toBe(true);
  });
});
