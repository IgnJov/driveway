import type { TripSummary } from '../types/ipc';

export const TRIP_ROUTE_COLORS = [
  '#fbbf24', // amber-400
  '#38bdf8', // sky-400
  '#34d399', // emerald-400
  '#fb7185', // rose-400
  '#a78bfa', // violet-400
  '#22d3ee', // cyan-400
  '#fb923c', // orange-400
] as const;

export interface ProjectedTripRoute {
  tripId: string;
  path: string;
  color: string;
  startX: number;
  startY: number;
}

export function getTripRouteColor(tripIndex: number): string {
  const safe = Number.isFinite(tripIndex) ? Math.abs(Math.floor(tripIndex)) : 0;
  return TRIP_ROUTE_COLORS[safe % TRIP_ROUTE_COLORS.length];
}

function extractValidPoints(overviewPath: [number, number, number][]): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < overviewPath.length; i++) {
    const [lat, lon] = overviewPath[i];
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      !(lat === 0 && lon === 0)
    ) {
      pts.push([lat, lon]);
    }
  }
  return pts;
}

function buildSvgPath(
  pts: Array<[number, number]>,
  project: (lat: number, lon: number) => [number, number],
): string {
  if (pts.length < 2) return '';
  let d = '';
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = project(pts[i][0], pts[i][1]);
    d += i === 0 ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  return d;
}

export function projectRouteToSvgPath(
  overviewPath: [number, number, number][],
  width: number,
  height: number,
  padding = 10,
): string {
  const pts = extractValidPoints(overviewPath);
  if (pts.length < 2 || width <= 0 || height <= 0) return '';

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const [lat, lon] of pts) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }

  const meanLatRad = (((minLat + maxLat) * 0.5) * Math.PI) / 180;
  const cosLat = Math.max(0.2, Math.cos(meanLatRad));
  const rawSpanX = Math.max((maxLon - minLon) * cosLat, 1e-5);
  const rawSpanY = Math.max(maxLat - minLat, 1e-5);

  const availW = Math.max(1, width - padding * 2);
  const availH = Math.max(1, height - padding * 2);
  const scale = Math.min(availW / rawSpanX, availH / rawSpanY);

  const usedW = rawSpanX * scale;
  const usedH = rawSpanY * scale;
  const offsetX = (width - usedW) * 0.5;
  const offsetY = (height - usedH) * 0.5;

  return buildSvgPath(pts, (lat, lon) => [
    offsetX + (lon - minLon) * cosLat * scale,
    offsetY + (maxLat - lat) * scale,
  ]);
}

export function projectAllTripsToSvgPaths(
  trips: TripSummary[],
  width: number,
  height: number,
  padding = 24,
): ProjectedTripRoute[] {
  if (trips.length === 0 || width <= 0 || height <= 0) return [];

  const validByTrip: Array<{ trip: TripSummary; pts: Array<[number, number]> }> = [];
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  for (const trip of trips) {
    if (!trip.hasGps || trip.overviewPath.length < 2) continue;
    const pts = extractValidPoints(trip.overviewPath);
    if (pts.length < 2) continue;
    validByTrip.push({ trip, pts });
    for (const [lat, lon] of pts) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }
  }

  if (validByTrip.length === 0) return [];

  const meanLatRad = (((minLat + maxLat) * 0.5) * Math.PI) / 180;
  const cosLat = Math.max(0.2, Math.cos(meanLatRad));
  const rawSpanX = Math.max((maxLon - minLon) * cosLat, 1e-5);
  const rawSpanY = Math.max(maxLat - minLat, 1e-5);

  const availW = Math.max(1, width - padding * 2);
  const availH = Math.max(1, height - padding * 2);
  const scale = Math.min(availW / rawSpanX, availH / rawSpanY);

  const usedW = rawSpanX * scale;
  const usedH = rawSpanY * scale;
  const offsetX = (width - usedW) * 0.5;
  const offsetY = (height - usedH) * 0.5;

  const project = (lat: number, lon: number): [number, number] => [
    offsetX + (lon - minLon) * cosLat * scale,
    offsetY + (maxLat - lat) * scale,
  ];

  return validByTrip.map(({ trip, pts }) => {
    const [startX, startY] = project(pts[0][0], pts[0][1]);
    return {
      tripId: trip.id,
      path: buildSvgPath(pts, project),
      color: getTripRouteColor(trip.index),
      startX,
      startY,
    };
  });
}
