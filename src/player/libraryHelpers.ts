import type { LibraryMetadata, TripBookmark, TripSummary } from '../types/ipc';

export const EMPTY_LIBRARY: LibraryMetadata = {
  tripNames: {},
  tripNotes: {},
  bookmarks: [],
};

export function getTripDisplayName(trip: TripSummary, library: LibraryMetadata): string {
  const custom = library.tripNames[trip.startLocalIso]?.trim();
  return custom && custom.length > 0 ? custom : `Trip ${trip.index + 1}`;
}

export function getTripNote(trip: TripSummary, library: LibraryMetadata): string {
  return library.tripNotes[trip.startLocalIso]?.trim() ?? '';
}

export function getTripBookmarks(
  tripKey: string | null,
  library: LibraryMetadata,
): TripBookmark[] {
  if (!tripKey) return [];
  return library.bookmarks
    .filter((b) => b.tripKey === tripKey)
    .sort((a, b) => a.tSec - b.tSec);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}
