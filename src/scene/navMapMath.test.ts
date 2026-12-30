import { describe, expect, it } from 'vitest';
import {
  buildTileUrl,
  clampZoom,
  findNearestSampleOnScreen,
  getVisibleTiles,
  latLonToWorldPx,
  MAX_ZOOM,
  MIN_ZOOM,
  TILE_SIZE,
} from './navMapMath';

describe('navMapMath', () => {
  it('clamps zoom within supported bounds', () => {
    expect(clampZoom(2)).toBe(MIN_ZOOM);
    expect(clampZoom(99)).toBe(MAX_ZOOM);
    expect(clampZoom(16)).toBe(16);
    expect(clampZoom(Number.NaN)).toBe(16);
  });

  it('projects equator and Jakarta coordinates monotonically', () => {
    const eq = latLonToWorldPx(0, 0, 1);
    expect(eq.x).toBeCloseTo(TILE_SIZE, 4);
    expect(eq.y).toBeCloseTo(TILE_SIZE, 4);

    const north = latLonToWorldPx(-6.2, 106.8, 16);
    const south = latLonToWorldPx(-6.3, 106.8, 16);
    const east = latLonToWorldPx(-6.2, 106.9, 16);
    expect(south.y).toBeGreaterThan(north.y);
    expect(east.x).toBeGreaterThan(north.x);
  });

  it('enumerates visible tiles, wraps X, and omits out-of-range Y', () => {
    const tiles = getVisibleTiles(0, 179.99, 12, 400, 300);
    expect(tiles.length).toBeGreaterThan(0);
    const maxIdx = 1 << 12;
    for (const t of tiles) {
      expect(t.x).toBeGreaterThanOrEqual(0);
      expect(t.x).toBeLessThan(maxIdx);
      expect(t.y).toBeGreaterThanOrEqual(0);
      expect(t.y).toBeLessThan(maxIdx);
    }
    expect(tiles.some((t) => t.x === 0)).toBe(true);
    expect(tiles.some((t) => t.x === maxIdx - 1)).toBe(true);
  });

  it('builds Esri World Street Map (dark) and World Imagery (sat) tile URLs', () => {
    expect(buildTileUrl('dark', 16, 10, 20)).toBe(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/16/20/10',
    );
    expect(buildTileUrl('sat', 16, 10, 20)).toBe(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/16/20/10',
    );
  });

  it('finds nearest valid sample on screen and ignores invalid or distant clicks', () => {
    const samples = [
      { tSec: 10, lat: -6.2, lon: 106.8, valid: true },
      { tSec: 20, lat: -6.2001, lon: 106.8001, valid: false },
      { tSec: 30, lat: -6.21, lon: 106.81, valid: true },
    ];
    expect(
      findNearestSampleOnScreen(samples, -6.2, 106.8, 16, 400, 300, 200, 150, 18),
    ).toBe(10);
    expect(
      findNearestSampleOnScreen(samples, -6.2, 106.8, 16, 400, 300, 10, 10, 18),
    ).toBeNull();
  });
});
