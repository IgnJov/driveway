export const TILE_SIZE = 256;
export const MIN_ZOOM = 12;
export const MAX_ZOOM = 19;
export const DEFAULT_ZOOM = 16;

const MAX_LAT = 85.05112878;

export type NavMapStyle = "dark" | "sat";

export interface VisibleTile {
  z: number;
  x: number;
  y: number;
  drawX: number;
  drawY: number;
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_ZOOM;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

export function latLonToWorldPx(
  lat: number,
  lon: number,
  zoom: number,
): { x: number; y: number } {
  const clampedLat = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const x = ((lon + 180) / 360) * scale;
  const sinLat = Math.sin((clampedLat * Math.PI) / 180);
  const y =
    (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return { x, y };
}

export function getVisibleTiles(
  centerLat: number,
  centerLon: number,
  zoom: number,
  width: number,
  height: number,
): VisibleTile[] {
  if (width <= 0 || height <= 0) return [];
  const z = Math.round(clampZoom(zoom));
  const worldTiles = 1 << z;
  const center = latLonToWorldPx(centerLat, centerLon, z);
  const topLeftX = center.x - width / 2;
  const topLeftY = center.y - height / 2;

  const minTx = Math.floor(topLeftX / TILE_SIZE);
  const maxTx = Math.floor((topLeftX + width) / TILE_SIZE);
  const minTy = Math.floor(topLeftY / TILE_SIZE);
  const maxTy = Math.floor((topLeftY + height) / TILE_SIZE);

  const tiles: VisibleTile[] = [];
  for (let ty = minTy; ty <= maxTy; ty++) {
    if (ty < 0 || ty >= worldTiles) continue;
    for (let tx = minTx; tx <= maxTx; tx++) {
      const wrappedX = ((tx % worldTiles) + worldTiles) % worldTiles;
      tiles.push({
        z,
        x: wrappedX,
        y: ty,
        drawX: tx * TILE_SIZE - topLeftX,
        drawY: ty * TILE_SIZE - topLeftY,
      });
    }
  }
  return tiles;
}

export function buildTileUrl(
  style: NavMapStyle,
  z: number,
  x: number,
  y: number,
): string {
  if (style === "sat") {
    return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
  }
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${z}/${y}/${x}`;
}

export function findNearestSampleOnScreen(
  samples: Array<{ tSec: number; lat: number; lon: number; valid: boolean }>,
  centerLat: number,
  centerLon: number,
  zoom: number,
  width: number,
  height: number,
  clickX: number,
  clickY: number,
  maxDistPx = 18,
): number | null {
  if (samples.length === 0 || width <= 0 || height <= 0) return null;
  const center = latLonToWorldPx(centerLat, centerLon, zoom);
  const originX = center.x - width / 2;
  const originY = center.y - height / 2;

  let bestDistSq = maxDistPx * maxDistPx;
  let bestTime: number | null = null;

  for (const s of samples) {
    if (!s.valid || !Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
    if (s.lat === 0 && s.lon === 0) continue;
    const pt = latLonToWorldPx(s.lat, s.lon, zoom);
    const sx = pt.x - originX;
    const sy = pt.y - originY;
    const dx = sx - clickX;
    const dy = sy - clickY;
    const dSq = dx * dx + dy * dy;
    if (dSq <= bestDistSq) {
      bestDistSq = dSq;
      bestTime = s.tSec;
    }
  }
  return bestTime;
}
