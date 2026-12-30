import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { TripDetail } from '../types/ipc';
import {
  buildTileUrl,
  clampZoom,
  DEFAULT_ZOOM,
  findNearestSampleOnScreen,
  getVisibleTiles,
  latLonToWorldPx,
  TILE_SIZE,
  type NavMapStyle,
} from './navMapMath';

const MAX_CACHED_TILES = 240;
const DEFAULT_LAT = -6.2088;
const DEFAULT_LON = 106.8456;

type TileEntry = HTMLImageElement | 'loading' | 'error';

export interface NavMap2DProps {
  tripDetail: TripDetail | null;
  currentTimeSec: number;
  style: NavMapStyle;
  onStyleChange: (style: NavMapStyle) => void;
  onSeek: (tSec: number) => void;
  resetSignal: number;
  showRecenter?: boolean;
}

function sampleCurrentGps(
  detail: TripDetail | null,
  tSec: number,
): { lat: number; lon: number; headingDeg: number; valid: boolean } | null {
  if (!detail || detail.gpsSamples.length === 0) return null;
  const samples = detail.gpsSamples;
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (samples[mid].tSec <= tSec) lo = mid;
    else hi = mid - 1;
  }
  const s = samples[lo];
  if (s.valid && Number.isFinite(s.lat) && Number.isFinite(s.lon) && !(s.lat === 0 && s.lon === 0)) {
    return { lat: s.lat, lon: s.lon, headingDeg: s.headingDeg, valid: true };
  }
  for (const cand of samples) {
    if (
      cand.valid &&
      Number.isFinite(cand.lat) &&
      Number.isFinite(cand.lon) &&
      !(cand.lat === 0 && cand.lon === 0)
    ) {
      return { lat: cand.lat, lon: cand.lon, headingDeg: cand.headingDeg, valid: false };
    }
  }
  return null;
}

export const NavMap2D: React.FC<NavMap2DProps> = ({
  tripDetail,
  currentTimeSec,
  style,
  onStyleChange,
  onSeek,
  resetSignal,
  showRecenter = true,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tileCacheRef = useRef<Map<string, TileEntry>>(new Map());
  const panRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragRef = useRef<{ active: boolean; lastX: number; lastY: number; moved: number }>({
    active: false,
    lastX: 0,
    lastY: 0,
    moved: 0,
  });
  const zoomRef = useRef<number>(DEFAULT_ZOOM);
  const lastResetRef = useRef<number>(resetSignal);
  const [renderTick, setRenderTick] = useState(0);
  const [isPanned, setIsPanned] = useState(false);
  const [allTilesOffline, setAllTilesOffline] = useState(false);

  const scheduleRepaint = useCallback(() => {
    setRenderTick((t) => t + 1);
  }, []);

  useEffect(() => {
    if (resetSignal !== lastResetRef.current) {
      lastResetRef.current = resetSignal;
      panRef.current = { x: 0, y: 0 };
      zoomRef.current = DEFAULT_ZOOM;
      setIsPanned(false);
      scheduleRepaint();
    }
  }, [resetSignal, scheduleRepaint]);

  // Size canvas sharply for HiDPI displays
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
      }
      scheduleRepaint();
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);
    return () => ro.disconnect();
  }, [scheduleRepaint]);

  const computeCenter = useCallback(
    (zoom: number): { lat: number; lon: number; car: ReturnType<typeof sampleCurrentGps> } => {
      const car = sampleCurrentGps(tripDetail, currentTimeSec);
      const baseLat = car?.lat ?? DEFAULT_LAT;
      const baseLon = car?.lon ?? DEFAULT_LON;
      const pan = panRef.current;
      if (pan.x === 0 && pan.y === 0) {
        return { lat: baseLat, lon: baseLon, car };
      }
      // Shift center in Web Mercator pixel space by inverse pan offset
      const scale = TILE_SIZE * Math.pow(2, zoom);
      const base = latLonToWorldPx(baseLat, baseLon, zoom);
      const cx = base.x - pan.x;
      const cy = base.y - pan.y;
      const lon = (cx / scale) * 360 - 180;
      const n = Math.PI - (2 * Math.PI * cy) / scale;
      const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
      return { lat, lon, car };
    },
    [tripDetail, currentTimeSec],
  );

  // Main 2D canvas draw pass
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = container.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const dpr = canvas.width / width;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Obsidian base + subtle grid (offline fallback)
    ctx.fillStyle = '#090c11';
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = 'rgba(255,255,255,0.035)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let gx = 0; gx < width; gx += 32) {
      ctx.moveTo(gx + 0.5, 0);
      ctx.lineTo(gx + 0.5, height);
    }
    for (let gy = 0; gy < height; gy += 32) {
      ctx.moveTo(0, gy + 0.5);
      ctx.lineTo(width, gy + 0.5);
    }
    ctx.stroke();

    const zoom = clampZoom(zoomRef.current);
    const intZoom = Math.round(zoom);
    const { lat: centerLat, lon: centerLon, car } = computeCenter(intZoom);

    // 2. Raster tiles
    const tiles = getVisibleTiles(centerLat, centerLon, intZoom, width, height);
    const cache = tileCacheRef.current;
    let errorCount = 0;

    ctx.save();
    if (style === 'dark') {
      ctx.filter = 'invert(1) hue-rotate(180deg) brightness(0.86) contrast(1.05) saturate(0.65)';
    }

    for (const tile of tiles) {
      const key = `${style}:${tile.z}:${tile.x}:${tile.y}`;
      const existing = cache.get(key);
      if (existing instanceof HTMLImageElement) {
        ctx.drawImage(existing, tile.drawX, tile.drawY, TILE_SIZE, TILE_SIZE);
      } else if (existing === 'error') {
        errorCount++;
      } else if (!existing) {
        if (cache.size >= MAX_CACHED_TILES) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(key, 'loading');
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          cache.set(key, img);
          scheduleRepaint();
        };
        img.onerror = () => {
          cache.set(key, 'error');
          scheduleRepaint();
        };
        img.src = buildTileUrl(style, tile.z, tile.x, tile.y);
      }
    }

    ctx.restore();

    setAllTilesOffline(tiles.length > 0 && errorCount === tiles.length);

    const centerPx = latLonToWorldPx(centerLat, centerLon, intZoom);
    const originX = centerPx.x - width / 2;
    const originY = centerPx.y - height / 2;

    // 3. Trip route polyline
    if (tripDetail && tripDetail.gpsSamples.length > 1) {
      const samples = tripDetail.gpsSamples;
      const drawPath = () => {
        ctx.beginPath();
        let started = false;
        for (const s of samples) {
          if (!s.valid || !Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
          if (s.lat === 0 && s.lon === 0) continue;
          const pt = latLonToWorldPx(s.lat, s.lon, intZoom);
          const sx = pt.x - originX;
          const sy = pt.y - originY;
          if (!started) {
            ctx.moveTo(sx, sy);
            started = true;
          } else {
            ctx.lineTo(sx, sy);
          }
        }
      };

      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      drawPath();
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.65)';
      ctx.lineWidth = 6.5;
      ctx.stroke();

      drawPath();
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    // 4. Event pins
    if (tripDetail && tripDetail.eventPins.length > 0) {
      for (const pin of tripDetail.eventPins) {
        if (pin.lat === null || pin.lon === null) continue;
        const pt = latLonToWorldPx(pin.lat, pin.lon, intZoom);
        const sx = pt.x - originX;
        const sy = pt.y - originY;
        if (sx < -12 || sx > width + 12 || sy < -12 || sy > height + 12) continue;
        ctx.beginPath();
        ctx.arc(sx, sy, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#fb7185';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#090c11';
        ctx.stroke();
      }
    }

    // 5. Live directional car chevron
    if (car) {
      const pt = latLonToWorldPx(car.lat, car.lon, intZoom);
      const sx = pt.x - originX;
      const sy = pt.y - originY;

      ctx.save();
      ctx.translate(sx, sy);

      // Soft halo
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, Math.PI * 2);
      ctx.fillStyle = car.valid ? 'rgba(245, 158, 11, 0.25)' : 'rgba(244, 63, 94, 0.22)';
      ctx.fill();

      // Heading chevron (clockwise from North)
      const rad = ((Number.isFinite(car.headingDeg) ? car.headingDeg : 0) * Math.PI) / 180;
      ctx.rotate(rad);
      ctx.beginPath();
      ctx.moveTo(0, -10);
      ctx.lineTo(7, 8);
      ctx.lineTo(0, 4);
      ctx.lineTo(-7, 8);
      ctx.closePath();
      ctx.fillStyle = car.valid ? '#fbbf24' : '#fb7185';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#090c11';
      ctx.stroke();

      ctx.restore();
    }
  }, [tripDetail, currentTimeSec, style, renderTick, computeCenter, scheduleRepaint]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragRef.current = { active: true, lastX: e.clientX, lastY: e.clientY, moved: 0 };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.lastX;
    const dy = e.clientY - dragRef.current.lastY;
    dragRef.current.lastX = e.clientX;
    dragRef.current.lastY = e.clientY;
    dragRef.current.moved += Math.hypot(dx, dy);
    panRef.current = { x: panRef.current.x + dx, y: panRef.current.y + dy };
    setIsPanned(true);
    scheduleRepaint();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current.active) return;
    const totalMoved = dragRef.current.moved;
    dragRef.current.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Already released
    }
    if (totalMoved < 5 && tripDetail && canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      const intZoom = Math.round(clampZoom(zoomRef.current));
      const { lat, lon } = computeCenter(intZoom);
      const hitSec = findNearestSampleOnScreen(
        tripDetail.gpsSamples,
        lat,
        lon,
        intZoom,
        rect.width,
        rect.height,
        e.clientX - rect.left,
        e.clientY - rect.top,
      );
      if (hitSec !== null) {
        onSeek(hitSec);
      }
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 1 : -1;
    zoomRef.current = clampZoom(Math.round(zoomRef.current) + delta);
    scheduleRepaint();
  };

  return (
    <div ref={containerRef} className="absolute inset-0 z-[4] bg-[#090c11]">
      <canvas
        ref={canvasRef}
        tabIndex={0}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        onKeyDown={(e) => {
          const panStep = 48;
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            panRef.current = { x: panRef.current.x + panStep, y: panRef.current.y };
            setIsPanned(true);
            scheduleRepaint();
          } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            panRef.current = { x: panRef.current.x - panStep, y: panRef.current.y };
            setIsPanned(true);
            scheduleRepaint();
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            panRef.current = { x: panRef.current.x, y: panRef.current.y + panStep };
            setIsPanned(true);
            scheduleRepaint();
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            panRef.current = { x: panRef.current.x, y: panRef.current.y - panStep };
            setIsPanned(true);
            scheduleRepaint();
          } else if (e.key === '+' || e.key === '=') {
            e.preventDefault();
            zoomRef.current = clampZoom(Math.round(zoomRef.current) + 1);
            scheduleRepaint();
          } else if (e.key === '-') {
            e.preventDefault();
            zoomRef.current = clampZoom(Math.round(zoomRef.current) - 1);
            scheduleRepaint();
          } else if (e.key.toLowerCase() === 'r') {
            e.preventDefault();
            panRef.current = { x: 0, y: 0 };
            setIsPanned(false);
            scheduleRepaint();
          }
        }}
        className="h-full w-full cursor-grab touch-none active:cursor-grabbing"
        aria-label="2D navigation map"
      />

      {/* Top-left style switcher & optional re-center */}
      <div className="cockpit-dock absolute left-2.5 top-2.5 z-10 flex items-center gap-1 rounded-full px-1.5 py-1 text-[11px] font-medium text-zinc-200">
        <div role="group" aria-label="Map style" className="flex items-center gap-1">
          {(
            [
              { id: 'dark', label: 'Dark' },
              { id: 'sat', label: 'Sat' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={style === opt.id}
              onClick={() => onStyleChange(opt.id)}
              className={`rounded-full px-2 py-0.5 transition ${
                style === opt.id
                  ? 'bg-amber-400 font-semibold text-zinc-950 shadow-sm'
                  : 'text-zinc-200 hover:bg-white/10'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {showRecenter && isPanned && (
          <>
            <span className="mx-0.5 h-3.5 w-px bg-white/15" aria-hidden="true" />
            <button
              type="button"
              onClick={() => {
                panRef.current = { x: 0, y: 0 };
                setIsPanned(false);
                scheduleRepaint();
              }}
              className="rounded-full px-2 py-0.5 text-amber-200 transition hover:bg-white/10"
            >
              Re-center
            </button>
          </>
        )}
      </div>

      {/* Bottom-right subtle attribution / offline status */}
      <div className="pointer-events-none absolute bottom-2.5 right-2.5 z-10 rounded-full border border-white/10 bg-[#090b0f]/80 px-2.5 py-0.5 text-[10px] font-medium text-zinc-300 backdrop-blur-md">
        {allTilesOffline
          ? 'Offline Grid'
          : style === 'sat'
            ? '© Esri World Imagery'
            : '© Esri World Street Map'}
      </div>
    </div>
  );
};
