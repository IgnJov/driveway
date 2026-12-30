import { describe, expect, it } from 'vitest';
import {
  getTripRouteColor,
  projectAllTripsToSvgPaths,
  projectRouteToSvgPath,
  TRIP_ROUTE_COLORS,
} from './dashboardMap';
import type { TripSummary } from '../types/ipc';

function makeTrip(
  id: string,
  index: number,
  overviewPath: [number, number, number][],
  hasGps = true,
): TripSummary {
  return {
    id,
    index,
    startLocalIso: '2026-12-28T10:00:00',
    endLocalIso: '2026-12-28T10:30:00',
    durationSec: 1800,
    distanceKm: 10,
    maxSpeedKmh: 80,
    clipCount: 30,
    hasGps,
    overviewPath,
  };
}

describe('dashboardMap', () => {
  it('returns empty string for empty, single-point, or invalid routes', () => {
    expect(projectRouteToSvgPath([], 200, 100)).toBe('');
    expect(projectRouteToSvgPath([[-6.2, 106.8, 50]], 200, 100)).toBe('');
    expect(
      projectRouteToSvgPath(
        [
          [0, 0, 0],
          [Number.NaN, 106.8, 0],
        ],
        200,
        100,
      ),
    ).toBe('');
  });

  it('handles identical coordinates without NaN', () => {
    const path = projectRouteToSvgPath(
      [
        [-6.2, 106.8, 0],
        [-6.2, 106.8, 0],
      ],
      200,
      100,
      10,
    );
    expect(path).toContain('M ');
    expect(path).not.toContain('NaN');
  });

  it('projects multiple trips into a shared bounding box', () => {
    const t1 = makeTrip('t1', 0, [
      [-6.2, 106.8, 50],
      [-6.2, 106.9, 60],
    ]);
    const t2 = makeTrip('t2', 1, [
      [-6.3, 106.8, 40],
      [-6.3, 106.9, 55],
    ]);
    const tNoGps = makeTrip('t3', 2, [], false);

    const projected = projectAllTripsToSvgPaths([t1, t2, tNoGps], 400, 200, 20);
    expect(projected).toHaveLength(2);
    expect(projected[0].tripId).toBe('t1');
    expect(projected[1].tripId).toBe('t2');
    // t1 is further north than t2, so smaller SVG y
    expect(projected[0].startY).toBeLessThan(projected[1].startY);
    expect(projected[0].path).not.toContain('NaN');
    expect(projected[1].path).not.toContain('NaN');
  });

  it('cycles trip route colors deterministically', () => {
    expect(getTripRouteColor(0)).toBe(TRIP_ROUTE_COLORS[0]);
    expect(getTripRouteColor(TRIP_ROUTE_COLORS.length)).toBe(TRIP_ROUTE_COLORS[0]);
  });
});
