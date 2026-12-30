import { describe, expect, it } from 'vitest';
import type { CatalogIncident, TripDetail, TripSummary } from '../types/ipc';
import {
  buildIncidentMediaUrl,
  buildTripIncidents,
  findActiveIncidentIndex,
  formatDateGroupLabel,
  getLocalDateKey,
  groupCatalogIncidentsByTrip,
  stepIncident,
} from './incidents';

function makeDetail(overrides: Partial<TripDetail> = {}): TripDetail {
  return {
    summary: {
      id: 'trip-1',
      index: 0,
      startLocalIso: '2026-12-28T18:41:00',
      endLocalIso: '2026-12-28T19:00:00',
      durationSec: 1140,
      distanceKm: 12.4,
      maxSpeedKmh: 98,
      clipCount: 5,
      hasGps: true,
      overviewPath: [],
    },
    clips: [],
    gpsSamples: [
      { tSec: 10, lat: -6.2, lon: 106.8, speedKmh: 62, headingDeg: 0, valid: true },
      { tSec: 50, lat: -6.2, lon: 106.8, speedKmh: 84, headingDeg: 0, valid: true },
    ],
    gsensorSamples: [],
    medianGravity: 1000,
    eventPins: [],
    ...overrides,
  };
}

describe('incidents', () => {
  it('returns empty array for null or empty detail', () => {
    expect(buildTripIncidents(null, 0.35)).toEqual([]);
    expect(buildTripIncidents(makeDetail(), 0.35)).toEqual([]);
  });

  it('builds media URL matching OvercookedViewport format', () => {
    expect(
      buildIncidentMediaUrl('http://127.0.0.1:4242/', 'abc123', '/201photo/front/G_1.jpg'),
    ).toBe('http://127.0.0.1:4242/abc123/media/201photo/front/G_1.jpg');
    expect(buildIncidentMediaUrl('http://127.0.0.1:4242', 'abc123', null)).toBeNull();
  });

  it('merges photo pins and clustered bumps, dedupes ±3s around photos, and picks peak G', () => {
    const detail = makeDetail({
      eventPins: [
        {
          id: 'p1',
          tSec: 50,
          lat: -6.2,
          lon: 106.8,
          frontPhotoRelPath: '201photo/front/G_50.jpg',
          rearPhotoRelPath: null,
          label: 'Event #1',
        },
      ],
      gsensorSamples: [
        { tSec: 5, x: 0, y: 0, z: 0, normDeltaG: 0.2 }, // below threshold
        { tSec: 10, x: 0, y: 0, z: 0, normDeltaG: 0.38 }, // cluster 1 start
        { tSec: 13, x: 0, y: 0, z: 0, normDeltaG: 0.62 }, // cluster 1 peak -> Hard impact
        { tSec: 17, x: 0, y: 0, z: 0, normDeltaG: 0.41 }, // same cluster (<=8s from 10)
        { tSec: 25, x: 0, y: 0, z: 0, normDeltaG: 0.4 }, // cluster 2 (>8s from 10) -> G-sensor bump
        { tSec: 48, x: 0, y: 0, z: 0, normDeltaG: 0.52 }, // deduped by photo at 50, attached as peakG
        { tSec: 53, x: 0, y: 0, z: 0, normDeltaG: 0.45 }, // deduped by photo at 50
      ],
    });

    const list = buildTripIncidents(detail, 0.35);
    expect(list).toHaveLength(3);
    expect(list[0]).toMatchObject({ kind: 'bump', tSec: 13, label: 'Hard impact', peakG: 0.62, speedKmh: 62 });
    expect(list[1]).toMatchObject({ kind: 'bump', tSec: 25, label: 'G-sensor bump', peakG: 0.4 });
    expect(list[2]).toMatchObject({
      kind: 'photo',
      tSec: 50,
      label: 'Event #1',
      peakG: 0.52,
      speedKmh: 84,
      frontPhotoRelPath: '201photo/front/G_50.jpg',
    });

    // Live threshold sensitivity: raising threshold to 0.5 drops the 0.40 bump immediately
    const stricter = buildTripIncidents(detail, 0.5);
    expect(stricter).toHaveLength(2);
    expect(stricter.map((i) => i.tSec)).toEqual([13, 50]);
  });

  it('steps prev/next with 3s pre-roll and wraps around', () => {
    const detail = makeDetail({
      eventPins: [
        { id: 'a', tSec: 20, lat: null, lon: null, frontPhotoRelPath: null, rearPhotoRelPath: null, label: 'A' },
        { id: 'b', tSec: 60, lat: null, lon: null, frontPhotoRelPath: null, rearPhotoRelPath: null, label: 'B' },
        { id: 'c', tSec: 100, lat: null, lon: null, frontPhotoRelPath: null, rearPhotoRelPath: null, label: 'C' },
      ],
    });
    const list = buildTripIncidents(detail, 0.35);

    // At 0s, next is A (20s)
    expect(stepIncident(list, 0, 'next', 3)?.id).toBe('a');
    // At A's pre-roll (17s), next is B (60s), prev wraps to C (100s)
    expect(findActiveIncidentIndex(list, 17, 3)).toBe(0);
    expect(stepIncident(list, 17, 'next', 3)?.id).toBe('b');
    expect(stepIncident(list, 17, 'prev', 3)?.id).toBe('c');
    // At C's pre-roll (97s), next wraps to A (20s), prev is B (60s)
    expect(stepIncident(list, 97, 'next', 3)?.id).toBe('a');
    expect(stepIncident(list, 97, 'prev', 3)?.id).toBe('b');
  });

  it('formats local date keys without timezone shift', () => {
    const key = getLocalDateKey('2026-12-28T23:55:00');
    expect(key).toBe('2026-12-28');
    expect(formatDateGroupLabel(key)).toBe('Mon, Dec 28');
  });

  it('groups catalog incidents by trip newest-first and sorts events chronologically', () => {
    expect(groupCatalogIncidentsByTrip([], [])).toEqual([]);

    const olderTrip: TripSummary = {
      id: 't1',
      index: 0,
      startLocalIso: '2026-12-27T08:00:00',
      endLocalIso: '2026-12-27T08:30:00',
      durationSec: 1800,
      distanceKm: 15,
      maxSpeedKmh: 80,
      clipCount: 3,
      hasGps: true,
      overviewPath: [],
    };
    const newerTrip: TripSummary = {
      ...olderTrip,
      id: 't2',
      index: 1,
      startLocalIso: '2026-12-28T18:00:00',
      endLocalIso: '2026-12-28T18:45:00',
    };
    const inc = (overrides: Partial<CatalogIncident>): CatalogIncident => ({
      id: 'i',
      tripId: 't1',
      tripIndex: 0,
      tripStartLocalIso: olderTrip.startLocalIso,
      kind: 'bump',
      tSec: 10,
      label: 'G-sensor bump',
      peakG: 0.4,
      speedKmh: 50,
      frontPhotoRelPath: null,
      rearPhotoRelPath: null,
      ...overrides,
    });

    const groups = groupCatalogIncidentsByTrip(
      [
        inc({ id: 't1-late', tripId: 't1', tSec: 90 }),
        inc({ id: 't2-bump-tie', tripId: 't2', tripIndex: 1, tripStartLocalIso: newerTrip.startLocalIso, kind: 'bump', tSec: 30 }),
        inc({ id: 't2-photo-tie', tripId: 't2', tripIndex: 1, tripStartLocalIso: newerTrip.startLocalIso, kind: 'photo', tSec: 30, label: 'Event #1' }),
        inc({ id: 't1-early', tripId: 't1', tSec: 15 }),
        inc({ id: 'orphan', tripId: 'missing', tripIndex: 2, tripStartLocalIso: '2026-12-26T10:00:00', tSec: 5 }),
      ],
      [olderTrip, newerTrip],
    );

    expect(groups.map((g) => g.tripId)).toEqual(['t2', 't1', 'missing']);
    expect(groups[0].trip).toBe(newerTrip);
    expect(groups[0].incidents.map((i) => i.id)).toEqual(['t2-photo-tie', 't2-bump-tie']);
    expect(groups[1].trip).toBe(olderTrip);
    expect(groups[1].incidents.map((i) => i.id)).toEqual(['t1-early', 't1-late']);
    expect(groups[2].trip).toBeNull();
  });

  it('percent-encodes special characters per segment in incident media URLs', () => {
    expect(buildIncidentMediaUrl('http://127.0.0.1:9999', 'tok', '201photo/front/ev #1?a=1 50%.jpg')).toBe(
      'http://127.0.0.1:9999/tok/media/201photo/front/ev%20%231%3Fa%3D1%2050%25.jpg',
    );
  });
});
