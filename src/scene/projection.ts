import type { OsmCellKey } from "../types/ipc";

/** Fixed grid cell size (~750 m at equatorial latitudes). */
export const CELL_DEG = 0.00675;

const METERS_PER_DEG_LAT = 111_320;

export interface LocalPoint {
  x: number;
  z: number;
}

export interface LocalProjector {
  originLat: number;
  originLon: number;
  latLonToMeters: (lat: number, lon: number) => LocalPoint;
  metersToLatLon: (x: number, z: number) => { lat: number; lon: number };
}

/**
 * Equirectangular local tangent-plane projector anchored at (originLat, originLon).
 * East maps to +X, North maps to -Z (Three.js right-handed Y-up convention).
 */
export function createLocalProjector(
  originLat: number,
  originLon: number,
): LocalProjector {
  const cosLat = Math.cos((originLat * Math.PI) / 180);
  const metersPerDegLon = METERS_PER_DEG_LAT * cosLat;

  return {
    originLat,
    originLon,
    latLonToMeters(lat: number, lon: number): LocalPoint {
      return {
        x: (lon - originLon) * metersPerDegLon,
        z: -(lat - originLat) * METERS_PER_DEG_LAT,
      };
    },
    metersToLatLon(x: number, z: number): { lat: number; lon: number } {
      return {
        lat: originLat - z / METERS_PER_DEG_LAT,
        lon: originLon + x / metersPerDegLon,
      };
    },
  };
}

export function latLonToCell(lat: number, lon: number): OsmCellKey {
  return {
    cellX: Math.floor(lon / CELL_DEG),
    cellY: Math.floor(lat / CELL_DEG),
  };
}

export function cellBounds(cellX: number, cellY: number): {
  south: number;
  west: number;
  north: number;
  east: number;
} {
  const west = cellX * CELL_DEG;
  const south = cellY * CELL_DEG;
  return {
    south,
    west,
    north: south + CELL_DEG,
    east: west + CELL_DEG,
  };
}

/**
 * Returns the (2*radius+1)×(2*radius+1) ring of 750 m grid cells centered on (lat, lon).
 * radius = 1 (default) returns 9 cells for full mode; radius = 0 returns 1 active cell for lite mode.
 */
export function getCorridorCells(
  lat: number,
  lon: number,
  radius = 1,
): OsmCellKey[] {
  const center = latLonToCell(lat, lon);
  const r = Math.max(0, Math.floor(radius));
  const cells: OsmCellKey[] = [];
  for (let dx = -r; dx <= r; dx += 1) {
    for (let dy = -r; dy <= r; dy += 1) {
      cells.push({
        cellX: center.cellX + dx,
        cellY: center.cellY + dy,
      });
    }
  }
  return cells;
}

export function cellKeyString(cellX: number, cellY: number): string {
  return `${cellX}:${cellY}`;
}

/**
 * Collects unique upcoming OSM grid cells along the GPS track ahead of
 * `currentTimeSec`, scaling the lookahead horizon with `playbackSpeed`.
 */
export function getLookaheadRouteCells(
  gpsSamples: ReadonlyArray<{ tSec: number; lat: number; lon: number; valid: boolean }>,
  currentTimeSec: number,
  playbackSpeed = 1,
  maxCells = 6,
): OsmCellKey[] {
  if (gpsSamples.length === 0 || maxCells <= 0) return [];

  const speed = Math.max(1, Number.isFinite(playbackSpeed) ? playbackSpeed : 1);
  const horizonSec = Math.max(45, 45 * speed);
  const endTimeSec = currentTimeSec + horizonSec;

  // Binary search to first sample with tSec >= currentTimeSec
  let lo = 0;
  let hi = gpsSamples.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (gpsSamples[mid].tSec < currentTimeSec) lo = mid + 1;
    else hi = mid;
  }

  const seen = new Set<string>();
  const cells: OsmCellKey[] = [];
  for (let i = lo; i < gpsSamples.length && cells.length < maxCells; i += 1) {
    const s = gpsSamples[i];
    if (s.tSec > endTimeSec) break;
    if (
      !s.valid ||
      !Number.isFinite(s.lat) ||
      !Number.isFinite(s.lon) ||
      (s.lat === 0 && s.lon === 0)
    ) {
      continue;
    }
    const cell = latLonToCell(s.lat, s.lon);
    const key = cellKeyString(cell.cellX, cell.cellY);
    if (!seen.has(key)) {
      seen.add(key);
      cells.push(cell);
    }
  }
  return cells;
}
