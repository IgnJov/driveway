import { describe, expect, it } from "vitest";
import type { TripDetail } from "../types/ipc";
import { sampleCarTelemetry } from "./carPhysics";
import { createOvercookedCar } from "./overcookedCar";

function makeTripDetail(overrides: Partial<TripDetail> = {}): TripDetail {
  return {
    summary: {
      id: "trip-1",
      index: 1,
      startLocalIso: "2026-12-29T10:00:00",
      endLocalIso: "2026-12-29T10:01:00",
      durationSec: 60,
      distanceKm: 1.0,
      maxSpeedKmh: 50,
      clipCount: 1,
      hasGps: true,
      overviewPath: [],
    },
    clips: [],
    gpsSamples: [],
    gsensorSamples: [],
    medianGravity: 1000,
    eventPins: [],
    ...overrides,
  };
}

describe("carPhysics", () => {
  it("test_car_physics_brake_dive_turn_roll_and_bump_alert", () => {
    const detail = makeTripDetail({
      gpsSamples: [
        { tSec: 0, lat: -6.131, lon: 106.69, speedKmh: 40, headingDeg: 0, valid: true },
        { tSec: 2, lat: -6.1308, lon: 106.6901, speedKmh: 10, headingDeg: 40, valid: true },
      ],
      gsensorSamples: [
        { tSec: 0.9, x: 0, y: 0, z: 1000, normDeltaG: 0.05 },
        { tSec: 1.0, x: 0, y: 0, z: 1520, normDeltaG: 0.52 },
        { tSec: 1.2, x: 0, y: 0, z: 1010, normDeltaG: 0.04 },
      ],
    });

    const pose = sampleCarTelemetry(detail, 1.0, 0.35);

    expect(pose.hasGps).toBe(true);
    expect(pose.braking).toBe(true);
    expect(pose.pitchRad).toBeGreaterThan(0);
    expect(Math.abs(pose.rollRad)).toBeGreaterThan(0.02);
    expect(pose.bumpAlert).toBe(true);
    expect(pose.bounceY).toBeGreaterThan(0);
    expect(Number.isFinite(pose.x)).toBe(true);
    expect(Number.isFinite(pose.z)).toBe(true);
  });

  it("test_car_physics_holds_position_on_gps_loss", () => {
    const detail = makeTripDetail({
      gpsSamples: [
        { tSec: 0, lat: -6.131, lon: 106.69, speedKmh: 30, headingDeg: 90, valid: true },
        { tSec: 1, lat: -6.131, lon: 106.6901, speedKmh: 30, headingDeg: 90, valid: true },
        { tSec: 2, lat: 0, lon: 0, speedKmh: 0, headingDeg: 0, valid: false },
        { tSec: 3, lat: -6.131, lon: 106.6901, speedKmh: 0, headingDeg: 0, valid: false },
      ],
    });

    const lastValid = sampleCarTelemetry(detail, 1.0, 0.35);
    const lost = sampleCarTelemetry(detail, 2.0, 0.35);

    expect(lost.hasGps).toBe(false);
    expect(Number.isNaN(lost.x)).toBe(false);
    expect(Number.isNaN(lost.z)).toBe(false);
    expect(lost.x).toBeCloseTo(lastValid.x, 3);
    expect(lost.z).toBeCloseTo(lastValid.z, 3);
    // Must not jump to origin (0, 0) when last valid fix was at t=1.0
    expect(Math.hypot(lost.x, lost.z)).toBeGreaterThan(5);
  });

  it("test_overcooked_car_uses_diorama_scale_and_contact_shadow", () => {
    const car = createOvercookedCar("van");
    car.update(
      {
        x: 10,
        z: -5,
        headingRad: 0.4,
        speedKmh: 30,
        pitchRad: 0,
        rollRad: 0.12,
        bounceY: 0,
        braking: false,
        bumpAlert: false,
        hasGps: true,
      },
      "night",
      0.016,
      1.0,
    );

    expect(car.group.scale.x).toBeGreaterThanOrEqual(1.6);
    expect(car.group.getObjectByName("contact-shadow")).toBeDefined();
    expect(car.group.getObjectByName("ground-halo")).toBeDefined();

    car.dispose();
  });

  it("tracks elevated Y, activates brake glow, and turns on headlights in daytime tunnels", () => {
    const car = createOvercookedCar("van");
    car.update(
      {
        x: 4,
        z: 8,
        y: 2.78,
        inTunnel: true,
        headingRad: 0,
        speedKmh: 45,
        pitchRad: 0.05,
        rollRad: 0,
        bounceY: 0,
        braking: true,
        bumpAlert: false,
        hasGps: true,
      },
      "day",
      0.016,
      1.0,
    );

    expect(car.group.position.y).toBeCloseTo(2.78, 3);

    const brakeGlows: boolean[] = [];
    const conesVisible: boolean[] = [];
    car.group.traverse((obj) => {
      if (obj.name === "brake-glow") {
        brakeGlows.push(obj.visible);
      }
      const mesh = obj as { geometry?: { type?: string }; visible: boolean };
      if (mesh.geometry?.type === "ConeGeometry") {
        conesVisible.push(mesh.visible);
      }
    });

    expect(brakeGlows.length).toBe(2);
    expect(brakeGlows.every(Boolean)).toBe(true);
    expect(conesVisible.length).toBe(2);
    expect(conesVisible.every(Boolean)).toBe(true);

    car.dispose();
  });
});
