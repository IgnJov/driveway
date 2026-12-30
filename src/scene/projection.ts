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
