import type { CatalogIncident, GpsSample, TripDetail, TripSummary } from '../types/ipc';

export type IncidentKind = 'photo' | 'bump';

export interface TripIncident {
  id: string;
  kind: IncidentKind;
  tSec: number;
  label: string;
  peakG: number | null;
  speedKmh: number | null;
  frontPhotoRelPath: string | null;
  rearPhotoRelPath: string | null;
}

const DEFAULT_BUMP_THRESHOLD_G = 0.35;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function buildIncidentMediaUrl(
  baseUrl: string,
  token: string,
  relPath: string | null,
): string | null {
  if (!relPath || !baseUrl || !token) return null;
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanRel = relPath.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
  return `${cleanBase}/${token}/media/${cleanRel}`;
}

function findNearestValidSpeedKmh(gpsSamples: GpsSample[], tSec: number): number | null {
  if (gpsSamples.length === 0) return null;
  let lo = 0;
  let hi = gpsSamples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (gpsSamples[mid].tSec <= tSec) lo = mid;
    else hi = mid - 1;
  }
  const s = gpsSamples[lo];
  if (s && s.valid && Number.isFinite(s.speedKmh)) {
    return s.speedKmh;
  }
  // Check adjacent sample in case of a brief dropout
  const next = gpsSamples[lo + 1];
  if (next && next.valid && Math.abs(next.tSec - tSec) <= 3 && Number.isFinite(next.speedKmh)) {
    return next.speedKmh;
  }
  return null;
}

/**
 * Combines 201photo EventPins and live-clustered G-sensor bump events into a
 * single sorted list. Changing bumpThresholdG updates results immediately
 * without re-indexing the SD card.
 */
export function buildTripIncidents(
  detail: TripDetail | null,
  bumpThresholdG: number,
  cooldownSec = 8,
  photoDedupSec = 3,
): TripIncident[] {
  if (!detail) return [];

  const threshold =
    Number.isFinite(bumpThresholdG) && bumpThresholdG > 0
      ? bumpThresholdG
      : DEFAULT_BUMP_THRESHOLD_G;
  const hardImpactThreshold = Math.max(threshold * 1.5, 0.55);

  const incidents: TripIncident[] = [];
  const pins = detail.eventPins ?? [];
  const gsensor = detail.gsensorSamples ?? [];
  const gps = detail.gpsSamples ?? [];

  for (const pin of pins) {
    let maxNearbyG: number | null = null;
    for (const s of gsensor) {
      if (
        Number.isFinite(s.normDeltaG) &&
        s.normDeltaG >= threshold &&
        Math.abs(s.tSec - pin.tSec) <= photoDedupSec
      ) {
        if (maxNearbyG === null || s.normDeltaG > maxNearbyG) {
          maxNearbyG = s.normDeltaG;
        }
      }
    }
    incidents.push({
      id: pin.id,
      kind: 'photo',
      tSec: pin.tSec,
      label: pin.label,
      peakG: maxNearbyG,
      speedKmh: findNearestValidSpeedKmh(gps, pin.tSec),
      frontPhotoRelPath: pin.frontPhotoRelPath,
      rearPhotoRelPath: pin.rearPhotoRelPath,
    });
  }

  let clusterStartT: number | null = null;
  let clusterPeakT = 0;
  let clusterPeakG = 0;
  let clusterIndex = 0;

  const flushCluster = () => {
    if (clusterStartT === null) return;
    clusterIndex += 1;
    incidents.push({
      id: `${detail.summary.id}-bump-${clusterIndex}`,
      kind: 'bump',
      tSec: clusterPeakT,
      label: clusterPeakG >= hardImpactThreshold ? 'Hard impact' : 'G-sensor bump',
      peakG: clusterPeakG,
      speedKmh: findNearestValidSpeedKmh(gps, clusterPeakT),
      frontPhotoRelPath: null,
      rearPhotoRelPath: null,
    });
    clusterStartT = null;
    clusterPeakT = 0;
    clusterPeakG = 0;
  };

  for (const s of gsensor) {
    if (!Number.isFinite(s.normDeltaG) || s.normDeltaG < threshold) {
      continue;
    }
    if (pins.some((p) => Math.abs(p.tSec - s.tSec) <= photoDedupSec)) {
      continue;
    }
    if (clusterStartT === null || s.tSec - clusterStartT > cooldownSec) {
      flushCluster();
      clusterStartT = s.tSec;
      clusterPeakT = s.tSec;
      clusterPeakG = s.normDeltaG;
    } else if (s.normDeltaG > clusterPeakG) {
      clusterPeakG = s.normDeltaG;
      clusterPeakT = s.tSec;
    }
  }
  flushCluster();

  incidents.sort((a, b) => a.tSec - b.tSec || (a.kind === 'photo' ? -1 : 1));
  return incidents;
}

export function findActiveIncidentIndex(
  incidents: TripIncident[],
  currentTimeSec: number,
  preRollSec = 3,
): number {
  let bestIdx = -1;
  let bestDist = Infinity;

  for (let i = 0; i < incidents.length; i++) {
    const t = incidents[i].tSec;
    if (currentTimeSec >= t - preRollSec - 0.5 && currentTimeSec <= t + 5) {
      const dist = Math.abs(currentTimeSec - t);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
  }

  return bestIdx;
}

export function stepIncident(
  incidents: TripIncident[],
  currentTimeSec: number,
  direction: 'prev' | 'next',
  preRollSec = 3,
): TripIncident | null {
  if (incidents.length === 0) return null;

  if (direction === 'next') {
    for (const inc of incidents) {
      if (inc.tSec > currentTimeSec + preRollSec + 0.75) {
        return inc;
      }
    }
    return incidents[0];
  }

  // Previous: if currently sitting inside an incident's pre-roll window, step one before it.
  for (let i = 0; i < incidents.length; i++) {
    const t = incidents[i].tSec;
    if (currentTimeSec >= t - preRollSec - 0.5 && currentTimeSec <= t + 0.5) {
      return incidents[(i - 1 + incidents.length) % incidents.length];
    }
  }

  for (let i = incidents.length - 1; i >= 0; i--) {
    if (incidents[i].tSec < currentTimeSec - 0.75) {
      return incidents[i];
    }
  }
  return incidents[incidents.length - 1];
}

export interface IncidentTripGroup {
  tripId: string;
  tripIndex: number;
  tripStartLocalIso: string;
  trip: TripSummary | null;
  incidents: CatalogIncident[];
}

export function groupCatalogIncidentsByTrip(
  incidents: CatalogIncident[],
  trips: TripSummary[],
): IncidentTripGroup[] {
  if (incidents.length === 0) return [];

  const tripById = new Map<string, TripSummary>();
  for (const trip of trips) {
    tripById.set(trip.id, trip);
  }

  const groupMap = new Map<string, IncidentTripGroup>();
  for (const inc of incidents) {
    const existing = groupMap.get(inc.tripId);
    if (existing) {
      existing.incidents.push(inc);
    } else {
      groupMap.set(inc.tripId, {
        tripId: inc.tripId,
        tripIndex: inc.tripIndex,
        tripStartLocalIso: inc.tripStartLocalIso,
        trip: tripById.get(inc.tripId) ?? null,
        incidents: [inc],
      });
    }
  }

  const groups = Array.from(groupMap.values());
  for (const group of groups) {
    group.incidents.sort((a, b) => a.tSec - b.tSec || (a.kind === 'photo' ? -1 : 1));
  }
  groups.sort((a, b) => b.tripStartLocalIso.localeCompare(a.tripStartLocalIso));
  return groups;
}

export function getLocalDateKey(startLocalIso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(startLocalIso);
  if (!m) return 'unknown';
  return `${m[1]}-${m[2]}-${m[3]}`;
}

export function formatDateGroupLabel(dateKey: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return dateKey;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return `${WEEKDAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}
