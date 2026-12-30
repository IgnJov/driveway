export interface CatalogIncident {
  id: string;
  tripId: string;
  tripIndex: number;
  tripStartLocalIso: string;
  kind: 'photo' | 'bump';
  tSec: number;
  label: string;
  peakG: number | null;
  speedKmh: number | null;
  frontPhotoRelPath: string | null;
  rearPhotoRelPath: string | null;
}

export interface DriveCatalog {
  dcimRoot: string;
  mediaBaseUrl: string;
  mediaToken: string;
  trips: TripSummary[];
  totalClips: number;
  incidents?: CatalogIncident[];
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
  photoPinCount?: number;
  bumpEventCount?: number;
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
  mapQuality: "full" | "lite" | "2d";
  streamQuality: "1080p" | "source";
}

export type ExportClipChannel = 'front' | 'rear' | 'pip';

export interface ExportClipRequest {
  tripId: string;
  startSec: number;
  endSec: number;
  outputPath: string;
  channel: ExportClipChannel;
}

export interface ExportClipResult {
  outputPath: string;
  durationSec: number;
  bytesWritten: number;
}

export interface ExportGpxResult {
  outputPath: string;
  pointCount: number;
}

export interface TripBookmark {
  id: string;
  tripKey: string;
  tSec: number;
  label: string;
  createdAtIso: string;
}

export interface LibraryMetadata {
  tripNames: Record<string, string>;
  tripNotes: Record<string, string>;
  bookmarks: TripBookmark[];
}

export interface ArchiveTripResult {
  archiveDir: string;
  filesCopied: number;
  bytesCopied: number;
}

export interface TauriApi {
  detectDcimDrives(): Promise<string[]>;
  loadDcimCatalog(dcimRoot: string): Promise<DriveCatalog>;
  getTripDetail(tripId: string): Promise<TripDetail>;
  getOsmCell(cellX: number, cellY: number): Promise<OsmCellData>;
  loadSettings(): Promise<AppSettings>;
  saveSettings(settings: AppSettings): Promise<void>;
  exportClipRange(req: ExportClipRequest): Promise<ExportClipResult>;
  exportTripGpx(tripId: string, outputPath: string): Promise<ExportGpxResult>;
  loadLibraryMetadata(): Promise<LibraryMetadata>;
  saveTripMetadata(
    tripKey: string,
    name: string | null,
    note: string | null,
  ): Promise<LibraryMetadata>;
  addTripBookmark(
    tripKey: string,
    tSec: number,
    label: string,
  ): Promise<LibraryMetadata>;
  deleteTripBookmark(bookmarkId: string): Promise<LibraryMetadata>;
  archiveTripToFolder(tripId: string, destDir: string): Promise<ArchiveTripResult>;
}
