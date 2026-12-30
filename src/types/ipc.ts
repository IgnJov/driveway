export interface DriveCatalog {
  dcimRoot: string;
  mediaBaseUrl: string;
  mediaToken: string;
  trips: TripSummary[];
  totalClips: number;
}

export interface TripSummary {
  id: string;
  index: number;
  startLocalIso: string;
  endLocalIso: string;
  durationSec: number;
  distanceKm: number;
  maxSpeedKmh: number;
  clipCount: number;
  hasGps: boolean;
  overviewPath: [number, number, number][]; // [lat, lon, speedKmh]
}

export interface TripDetail {
  summary: TripSummary;
  clips: ClipEntry[];
  gpsSamples: GpsSample[];
  gsensorSamples: GsensorSample[];
  medianGravity: number;
  eventPins: EventPin[];
}

export interface ClipEntry {
  id: string;
  frontRelPath: string;
  rearRelPath: string | null;
  startLocalIso: string;
  tripOffsetSec: number;
  durationSec: number;
  hasGps: boolean;
}

export interface GpsSample {
  tSec: number;
  lat: number;
  lon: number;
  speedKmh: number;
  headingDeg: number;
  valid: boolean;
}

export interface GsensorSample {
  tSec: number;
  x: number;
  y: number;
  z: number;
  normDeltaG: number;
}

export interface EventPin {
  id: string;
  tSec: number;
  lat: number | null;
  lon: number | null;
  frontPhotoRelPath: string | null;
  rearPhotoRelPath: string | null;
  label: string;
}

export interface OsmCellKey {
  cellX: number;
  cellY: number;
}

export interface OsmCellData {
  cellX: number;
  cellY: number;
  offlineFallback: boolean;
  buildings: OsmBuilding[];
  roads: OsmRoad[];
  waters: [number, number][][];
  parks: [number, number][][];
}

export interface OsmBuilding {
  footprint: [number, number][];
  heightM: number;
  paletteIdx: number;
}

export interface OsmRoad {
  points: [number, number][];
  name: string | null;
  class: string;
  widthM: number;
  layer?: number;
  isBridge?: boolean;
  isTunnel?: boolean;
}

export interface AppSettings {
  layout: string;
  splitPct: number;
  pipPos: string;
  carStyle: string;
  lightingMood: string;
  cameraMode: string;
  tiltShiftEnabled: boolean;
  bumpThresholdG: number;
  lastDcimRoot: string | null;
  mapQuality: "full" | "lite";
  streamQuality: "1080p" | "source";
}

export interface TauriApi {
  detectDcimDrives(): Promise<string[]>;
  loadDcimCatalog(dcimRoot: string): Promise<DriveCatalog>;
  getTripDetail(tripId: string): Promise<TripDetail>;
  getOsmCell(cellX: number, cellY: number): Promise<OsmCellData>;
  loadSettings(): Promise<AppSettings>;
  saveSettings(settings: AppSettings): Promise<void>;
}
