import { describe, expect, it } from 'vitest';
import type { LibraryMetadata, TripSummary } from '../types/ipc';
import {
  formatBytes,
  getTripBookmarks,
  getTripDisplayName,
  getTripNote,
} from './libraryHelpers';

const sampleTrip: TripSummary = {
  id: 'trip-0',
  index: 2,
  startLocalIso: '2026-12-28T18:41:00',
  endLocalIso: '2026-12-28T19:00:00',
  durationSec: 1140,
  distanceKm: 18.4,
  maxSpeedKmh: 92,
  clipCount: 19,
  hasGps: true,
  overviewPath: [],
};

describe('libraryHelpers', () => {
  it('falls back to Trip N and uses trimmed custom name and note', () => {
    const empty: LibraryMetadata = { tripNames: {}, tripNotes: {}, bookmarks: [] };
    expect(getTripDisplayName(sampleTrip, empty)).toBe('Trip 3');
    expect(getTripNote(sampleTrip, empty)).toBe('');

    const lib: LibraryMetadata = {
      tripNames: { [sampleTrip.startLocalIso]: '  Evening Toll Drive  ' },
      tripNotes: { [sampleTrip.startLocalIso]: '  Rain near exit 12  ' },
      bookmarks: [],
    };
    expect(getTripDisplayName(sampleTrip, lib)).toBe('Evening Toll Drive');
    expect(getTripNote(sampleTrip, lib)).toBe('Rain near exit 12');
  });

  it('filters and sorts bookmarks for the active trip key', () => {
    const lib: LibraryMetadata = {
      tripNames: {},
      tripNotes: {},
      bookmarks: [
        { id: 'b2', tripKey: sampleTrip.startLocalIso, tSec: 90, label: 'Second', createdAtIso: '' },
        { id: 'b3', tripKey: 'other-trip', tSec: 5, label: 'Other', createdAtIso: '' },
        { id: 'b1', tripKey: sampleTrip.startLocalIso, tSec: 15, label: 'First', createdAtIso: '' },
      ],
    };
    expect(getTripBookmarks(null, lib)).toEqual([]);
    const list = getTripBookmarks(sampleTrip.startLocalIso, lib);
    expect(list.map((b) => b.id)).toEqual(['b1', 'b2']);
  });

  it('formats byte sizes cleanly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBytes(2.5 * 1024 * 1024 * 1024)).toBe('2.50 GB');
  });
});
