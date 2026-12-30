import { describe, expect, it } from 'vitest';
import { buildTimelineSparkline } from './sparkline';
import type { GpsSample, GsensorSample } from '../types/ipc';

function gps(tSec: number, speedKmh: number, valid = true): GpsSample {
  return { tSec, lat: -6.2, lon: 106.8, speedKmh, headingDeg: 0, valid };
}

function gs(tSec: number, normDeltaG: number): GsensorSample {
  return { tSec, x: 0, y: 0, z: 1, normDeltaG };
}

describe('buildTimelineSparkline', () => {
  it('returns empty arrays for empty inputs or non-positive duration', () => {
    expect(buildTimelineSparkline([], [], 0, 0.35)).toEqual({
      speedPoints: [],
      gBars: [],
    });
    expect(buildTimelineSparkline([], [], 120, 0.35)).toEqual({
      speedPoints: [],
      gBars: [],
    });
    expect(buildTimelineSparkline([gps(10, 50)], [gs(10, 0.5)], -5, 0.35)).toEqual({
      speedPoints: [],
      gBars: [],
    });
  });

  it('normalizes valid GPS samples and fills interior gaps smoothly', () => {
    const samples = [gps(0, 0), gps(50, 80), gps(100, 120)];
    const res = buildTimelineSparkline(samples, [], 100, 0.35, 4, 4);
    expect(res.speedPoints).toHaveLength(5);
    expect(res.speedPoints[0]).toBeCloseTo(0);
    expect(res.speedPoints[1]).toBeCloseTo(40 / 120, 4);
    expect(res.speedPoints[2]).toBeCloseTo(80 / 120, 4);
    expect(res.speedPoints[3]).toBeCloseTo(100 / 120, 4);
    expect(res.speedPoints[4]).toBeCloseTo(1);
  });

  it('filters out invalid and non-finite GPS samples', () => {
    const samples = [
      gps(0, 100, false),
      gps(50, Number.NaN, true),
      gps(100, -10, true),
    ];
    expect(buildTimelineSparkline(samples, [], 100, 0.35, 4, 4).speedPoints).toEqual([]);
  });

  it('thresholds G-sensor bars and marks bumps >= bumpThresholdG', () => {
    // threshold 0.35 -> minDisplayG = max(0.18, 0.2275) = 0.2275, normMaxG = 0.8
    const gSamples = [
      gs(5, 0.1), // below minDisplayG -> omitted
      gs(30, 0.25), // displayed, not bump
      gs(80, 0.45), // displayed, isBump
      gs(82, 0.8), // same bucket peak overrides 0.45 -> 100%
    ];
    const res = buildTimelineSparkline([], gSamples, 100, 0.35, 10, 4);
    expect(res.gBars).toHaveLength(2);
    expect(res.gBars[0].isBump).toBe(false);
    expect(res.gBars[0].heightPct).toBeCloseTo((0.25 / 0.8) * 100, 3);
    expect(res.gBars[1].isBump).toBe(true);
    expect(res.gBars[1].heightPct).toBeCloseTo(100, 3);
  });
});
