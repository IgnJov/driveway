import { describe, expect, it } from "vitest";
import type { TripDetail } from "../types/ipc";
import { getInitialStreamAnchor, snapGroundAnchor } from "./OvercookedViewport";

function makeTripDetail(overrides: Partial<TripDetail> = {}): TripDetail {
  return {
    summary: {
      id: "trip-1",
      index: 0,
      startLocalIso: "2026-12-30T20:43:00",
      endLocalIso: "2026-12-30T20:55:00",
      durationSec: 720,
      distanceKm: 5.2,
      maxSpeedKmh: 62,
      clipCount: 4,
      hasGps: true,
      overviewPath: [
        [-6.14, 106.7, 25],
        [-6.15, 106.71, 30],
      ],
    },
    clips: [],
    gpsSamples: [],
    gsensorSamples: [],
    medianGravity: 1.0,
    eventPins: [],
    ...overrides,
  };
}

describe("OvercookedViewport helpers", () => {
  it("test_initial_corridor_anchor_uses_first_valid_gps", () => {
    const detail = makeTripDetail({
      gpsSamples: [
        { tSec: 0, lat: 0, lon: 0, speedKmh: 0, headingDeg: 0, valid: false },
        { tSec: 1, lat: -6.12, lon: 106.68, speedKmh: 0, headingDeg: 0, valid: false },
        { tSec: 2, lat: -6.13, lon: 106.69, speedKmh: 18, headingDeg: 90, valid: true },
        { tSec: 3, lat: -6.131, lon: 106.691, speedKmh: 22, headingDeg: 92, valid: true },
      ],
    });

    expect(getInitialStreamAnchor(detail)).toEqual({ lat: -6.13, lon: 106.69 });
  });

  it("falls back to summary.overviewPath[0] when no valid gpsSamples exist", () => {
    const detail = makeTripDetail({
      gpsSamples: [
        { tSec: 0, lat: 0, lon: 0, speedKmh: 0, headingDeg: 0, valid: false },
      ],
    });

    expect(getInitialStreamAnchor(detail)).toEqual({ lat: -6.14, lon: 106.7 });
    expect(getInitialStreamAnchor(null)).toBeNull();
  });

  it("test_ground_anchor_snaps_to_car_grid", () => {
    expect(snapGroundAnchor(2450, -1830, 80)).toEqual({ x: 2480, z: -1840 });
    expect(snapGroundAnchor(0, 0)).toEqual({ x: 0, z: 0 });
    expect(snapGroundAnchor(41, -39, 80)).toEqual({ x: 80, z: 0 });
  });
});
