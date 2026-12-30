import { describe, expect, it } from "vitest";
import {
  CELL_DEG,
  createLocalProjector,
  getCorridorCells,
  getLookaheadRouteCells,
  latLonToCell,
} from "./projection";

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

  it("test_get_lookahead_route_cells_scales_with_speed_and_deduplicates", () => {
    const baseLat = -6.2;
    const baseLon = 106.8;
    const samples = [
      { tSec: 0, lat: baseLat, lon: baseLon, valid: true },
      { tSec: 10, lat: baseLat, lon: baseLon, valid: true }, // duplicate cell
      { tSec: 20, lat: 0, lon: 0, valid: false }, // invalid GPS skipped
      { tSec: 30, lat: baseLat + CELL_DEG, lon: baseLon, valid: true }, // cell 2 within 1x (45s)
      { tSec: 120, lat: baseLat + CELL_DEG * 2, lon: baseLon, valid: true }, // outside 1x, inside 8x
      { tSec: 240, lat: baseLat + CELL_DEG * 3, lon: baseLon, valid: true }, // outside 1x, inside 8x
      { tSec: 300, lat: baseLat + CELL_DEG * 4, lon: baseLon, valid: true }, // outside 1x, inside 8x
    ];

    const c0 = latLonToCell(baseLat, baseLon);
    const c1 = latLonToCell(baseLat + CELL_DEG, baseLon);
    const c2 = latLonToCell(baseLat + CELL_DEG * 2, baseLon);
    const c3 = latLonToCell(baseLat + CELL_DEG * 3, baseLon);

    const slow = getLookaheadRouteCells(samples, 0, 1, 6);
    expect(slow).toEqual([c0, c1]);

    const fast = getLookaheadRouteCells(samples, 0, 8, 4);
    expect(fast).toEqual([c0, c1, c2, c3]);

    expect(getLookaheadRouteCells([], 0, 8, 6)).toEqual([]);
  });
});
