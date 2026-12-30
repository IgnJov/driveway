import type { GpsSample, GsensorSample } from '../types/ipc';

export interface SparklineGBar {
  xPct: number;
  heightPct: number;
  isBump: boolean;
}

export interface TimelineSparklineData {
  /** Normalized 0..1 speed values (length speedBuckets + 1) or [] if no valid GPS samples. */
  speedPoints: number[];
  /** G-sensor spike bars positioned along 0..100%. */
  gBars: SparklineGBar[];
}

export function buildTimelineSparkline(
  gpsSamples: GpsSample[],
  gsensorSamples: GsensorSample[],
  durationSec: number,
  bumpThresholdG: number,
  speedBuckets = 96,
  gBuckets = 72,
): TimelineSparklineData {
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  if (safeDuration <= 0) {
    return { speedPoints: [], gBars: [] };
  }

  const safeThreshold = Number.isFinite(bumpThresholdG) && bumpThresholdG > 0 ? bumpThresholdG : 0.35;

  // --- Speed curve buckets ---
  const speedPoints: number[] = [];
  if (speedBuckets > 0 && gpsSamples.length > 0) {
    const sum = new Float64Array(speedBuckets + 1);
    const count = new Uint32Array(speedBuckets + 1);
    let peakSpeed = 0;

    for (let i = 0; i < gpsSamples.length; i++) {
      const s = gpsSamples[i];
      if (
        !s.valid ||
        !Number.isFinite(s.tSec) ||
        !Number.isFinite(s.speedKmh) ||
        s.speedKmh < 0
      ) {
        continue;
      }
      const ratio = Math.max(0, Math.min(1, s.tSec / safeDuration));
      const idx = Math.round(ratio * speedBuckets);
      sum[idx] += s.speedKmh;
      count[idx] += 1;
      if (s.speedKmh > peakSpeed) {
        peakSpeed = s.speedKmh;
      }
    }

    let validBucketCount = 0;
    const raw = new Float64Array(speedBuckets + 1);
    for (let i = 0; i <= speedBuckets; i++) {
      if (count[i] > 0) {
        raw[i] = sum[i] / count[i];
        validBucketCount += 1;
      } else {
        raw[i] = -1;
      }
    }

    if (validBucketCount > 0) {
      // Fill empty interior and edge buckets by linear interpolation between known buckets
      let prevIdx = -1;
      for (let i = 0; i <= speedBuckets; i++) {
        if (raw[i] >= 0) {
          if (prevIdx === -1) {
            for (let k = 0; k < i; k++) raw[k] = raw[i];
          } else if (i - prevIdx > 1) {
            const startVal = raw[prevIdx];
            const endVal = raw[i];
            const span = i - prevIdx;
            for (let k = prevIdx + 1; k < i; k++) {
              raw[k] = startVal + ((endVal - startVal) * (k - prevIdx)) / span;
            }
          }
          prevIdx = i;
        }
      }
      if (prevIdx >= 0 && prevIdx < speedBuckets) {
        for (let k = prevIdx + 1; k <= speedBuckets; k++) {
          raw[k] = raw[prevIdx];
        }
      }

      const normMax = Math.max(80, peakSpeed);
      for (let i = 0; i <= speedBuckets; i++) {
        speedPoints.push(Math.max(0, Math.min(1, raw[i] / normMax)));
      }
    }
  }

  // --- G-sensor spike bars ---
  const gBars: SparklineGBar[] = [];
  if (gBuckets > 0 && gsensorSamples.length > 0) {
    const bucketPeak = new Float64Array(gBuckets);
    for (let i = 0; i < gsensorSamples.length; i++) {
      const s = gsensorSamples[i];
      if (!Number.isFinite(s.tSec) || !Number.isFinite(s.normDeltaG) || s.normDeltaG <= 0) {
        continue;
      }
      const ratio = Math.max(0, Math.min(1, s.tSec / safeDuration));
      const idx = Math.min(gBuckets - 1, Math.floor(ratio * gBuckets));
      if (s.normDeltaG > bucketPeak[idx]) {
        bucketPeak[idx] = s.normDeltaG;
      }
    }

    const minDisplayG = Math.max(0.18, safeThreshold * 0.65);
    const normMaxG = Math.max(0.8, safeThreshold * 2);

    for (let i = 0; i < gBuckets; i++) {
      const peakG = bucketPeak[i];
      if (peakG < minDisplayG) continue;
      gBars.push({
        xPct: ((i + 0.5) / gBuckets) * 100,
        heightPct: Math.min(100, (peakG / normMaxG) * 100),
        isBump: peakG >= safeThreshold,
      });
    }
  }

  return { speedPoints, gBars };
}
