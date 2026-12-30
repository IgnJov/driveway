import type { GpsSample, GsensorSample, TripDetail } from "../types/ipc";
import { createLocalProjector, type LocalProjector } from "./projection";

export interface CarPoseState {
  x: number;
  z: number;
  headingRad: number;
  speedKmh: number;
  pitchRad: number;
  rollRad: number;
  bounceY: number;
  braking: boolean;
  bumpAlert: boolean;
  hasGps: boolean;
}

const DEG_TO_RAD = Math.PI / 180;
const KMH_TO_MS = 1 / 3.6;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/** Shortest signed angle delta from a to b in degrees (-180..180]. */
function shortestAngleDeltaDeg(a: number, b: number): number {
  let d = ((b - a) % 360 + 540) % 360 - 180;
  if (d === -180) d = 180;
  return d;
}

function isUsableFix(s: GpsSample): boolean {
  return (
    s.valid &&
    Number.isFinite(s.lat) &&
    Number.isFinite(s.lon) &&
    !(s.lat === 0 && s.lon === 0)
  );
}

/**
 * Find the peak normalized G-sensor delta around tSec within a small window.
 */
function sampleBumpStrength(
  gsensor: GsensorSample[],
  tSec: number,
  windowSec = 0.25,
): number {
  if (gsensor.length === 0) return 0;

  // Binary search first index with t >= tSec - windowSec
  let lo = 0;
  let hi = gsensor.length;
  const start = tSec - windowSec;
  const end = tSec + windowSec;

  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (gsensor[mid].tSec < start) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  let peak = 0;
  for (let i = lo; i < gsensor.length && gsensor[i].tSec <= end; i += 1) {
    const val = gsensor[i].normDeltaG;
    if (Number.isFinite(val) && val > peak) {
      peak = val;
    }
  }
  return peak;
}

export function findDefaultProjector(detail: TripDetail): LocalProjector {
  const firstValid = detail.gpsSamples.find(isUsableFix);
  if (firstValid) {
    return createLocalProjector(firstValid.lat, firstValid.lon);
  }
  const overviewFirst = detail.summary.overviewPath[0];
  if (overviewFirst) {
    return createLocalProjector(overviewFirst[0], overviewFirst[1]);
  }
  return createLocalProjector(0, 0);
}

/**
 * Samples mount-angle-independent car kinematics at trip timestamp `tSec`.
 * - Brake-dive (`pitchRad > 0` nose-down) derives from GPS `dv/dt`.
 * - Turn-roll (`rollRad`) derives from GPS lateral acceleration `v * dθ/dt`.
 * - Suspension bounce & comic `!` alert derive from `normDeltaG > bumpThresholdG`.
 * - Void (`valid: false`) GPS fixes hold the last valid `(x, z)` and emit `hasGps: false`.
 */
export function sampleCarTelemetry(
  detail: TripDetail,
  tSec: number,
  bumpThresholdG: number,
  projector?: LocalProjector,
): CarPoseState {
  const gps = detail.gpsSamples;
  const bumpPeak = sampleBumpStrength(detail.gsensorSamples, tSec);
  const bumpAlert = bumpPeak > bumpThresholdG;
  const bounceY = bumpAlert
    ? clamp((bumpPeak - bumpThresholdG) * 0.9 + 0.14, 0.12, 0.55)
    : Math.min(bumpPeak * 0.08, 0.06);

  if (gps.length === 0) {
    return {
      x: 0,
      z: 0,
      headingRad: 0,
      speedKmh: 0,
      pitchRad: 0,
      rollRad: 0,
      bounceY,
      braking: false,
      bumpAlert,
      hasGps: false,
    };
  }

  const proj = projector ?? findDefaultProjector(detail);

  // Locate bracketing index such that gps[idx].tSec <= tSec < gps[idx+1].tSec
  let lo = 0;
  let hi = gps.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (gps[mid].tSec <= tSec) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const idx = lo;
  const curr = gps[idx];
  const next = idx + 1 < gps.length ? gps[idx + 1] : curr;

  // If the current sample at or immediately preceding tSec is invalid, hold the last valid fix.
  const currValid = isUsableFix(curr);
  if (!currValid) {
    let lastValid: GpsSample | null = null;
    for (let i = idx - 1; i >= 0; i -= 1) {
      if (isUsableFix(gps[i])) {
        lastValid = gps[i];
        break;
      }
    }
    if (!lastValid) {
      // Fall forward only if no prior valid fix exists in the entire trip
      for (let i = idx + 1; i < gps.length; i += 1) {
        if (isUsableFix(gps[i])) {
          lastValid = gps[i];
          break;
        }
      }
    }
    if (lastValid) {
      const pt = proj.latLonToMeters(lastValid.lat, lastValid.lon);
      return {
        x: pt.x,
        z: pt.z,
        headingRad: lastValid.headingDeg * DEG_TO_RAD,
        speedKmh: 0,
        pitchRad: 0,
        rollRad: 0,
        bounceY,
        braking: false,
        bumpAlert,
        hasGps: false,
      };
    }
    return {
      x: 0,
      z: 0,
      headingRad: 0,
      speedKmh: 0,
      pitchRad: 0,
      rollRad: 0,
      bounceY,
      braking: false,
      bumpAlert,
      hasGps: false,
    };
  }

  // Interpolate smoothly between curr and next when both are valid
  let lat = curr.lat;
  let lon = curr.lon;
  let speedKmh = curr.speedKmh;
  let headingDeg = curr.headingDeg;
  let accelMs2 = 0;
  let yawRateRadS = 0;

  const canLerp = isUsableFix(next) && next.tSec > curr.tSec;
  if (canLerp) {
    const dt = next.tSec - curr.tSec;
    const alpha = clamp((tSec - curr.tSec) / dt, 0, 1);
    lat = curr.lat + (next.lat - curr.lat) * alpha;
    lon = curr.lon + (next.lon - curr.lon) * alpha;
    speedKmh = curr.speedKmh + (next.speedKmh - curr.speedKmh) * alpha;

    const dHeadingDeg = shortestAngleDeltaDeg(curr.headingDeg, next.headingDeg);
    headingDeg = curr.headingDeg + dHeadingDeg * alpha;

    accelMs2 = ((next.speedKmh - curr.speedKmh) * KMH_TO_MS) / dt;
    yawRateRadS = (dHeadingDeg * DEG_TO_RAD) / dt;
  } else if (idx > 0 && isUsableFix(gps[idx - 1])) {
    const prev = gps[idx - 1];
    const dt = Math.max(0.05, curr.tSec - prev.tSec);
    const dHeadingDeg = shortestAngleDeltaDeg(prev.headingDeg, curr.headingDeg);
    accelMs2 = ((curr.speedKmh - prev.speedKmh) * KMH_TO_MS) / dt;
    yawRateRadS = (dHeadingDeg * DEG_TO_RAD) / dt;
  }

  const pt = proj.latLonToMeters(lat, lon);
  const speedMs = Math.max(0, speedKmh) * KMH_TO_MS;
  const latAccel = speedMs * yawRateRadS; // positive = turning right

  // Positive pitchRad = nose dive forward under braking (negative longitudinal accel)
  const pitchRad = clamp(-accelMs2 * 0.032, -0.14, 0.18);
  // Lateral body roll away from the turn
  const rollRad = clamp(latAccel * 0.038, -0.22, 0.22);
  const braking = accelMs2 < -1.1;

  return {
    x: Number.isFinite(pt.x) ? pt.x : 0,
    z: Number.isFinite(pt.z) ? pt.z : 0,
    headingRad: headingDeg * DEG_TO_RAD,
    speedKmh: Number.isFinite(speedKmh) ? speedKmh : 0,
    pitchRad,
    rollRad,
    bounceY,
    braking,
    bumpAlert,
    hasGps: true,
  };
}
