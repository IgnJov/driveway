import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import type {
  AppSettings,
  ArchiveTripResult,
  DriveCatalog,
  ExportClipRequest,
  ExportClipResult,
  ExportGpxResult,
  LibraryMetadata,
  OsmCellData,
  TauriApi,
  TripDetail,
} from '../types/ipc';

export const tauriClient: TauriApi = {
  detectDcimDrives(): Promise<string[]> {
    return invoke<string[]>('detect_dcim_drives');
  },

  loadDcimCatalog(dcimRoot: string): Promise<DriveCatalog> {
    return invoke<DriveCatalog>('load_dcim_catalog', { dcimRoot });
  },

  getTripDetail(tripId: string): Promise<TripDetail> {
    return invoke<TripDetail>('get_trip_detail', { tripId });
  },

  getOsmCell(cellX: number, cellY: number): Promise<OsmCellData> {
    return invoke<OsmCellData>('get_osm_cell', { cellX, cellY });
  },

  loadSettings(): Promise<AppSettings> {
    return invoke<AppSettings>('load_settings');
  },

  saveSettings(settings: AppSettings): Promise<void> {
    return invoke<void>('save_settings', { settings });
  },

  exportClipRange(req: ExportClipRequest): Promise<ExportClipResult> {
    return invoke<ExportClipResult>('export_clip_range', { req });
  },

  exportTripGpx(tripId: string, outputPath: string): Promise<ExportGpxResult> {
    return invoke<ExportGpxResult>('export_trip_gpx', { tripId, outputPath });
  },

  loadLibraryMetadata(): Promise<LibraryMetadata> {
    return invoke<LibraryMetadata>('load_library_metadata');
  },

  saveTripMetadata(
    tripKey: string,
    name: string | null,
    note: string | null,
  ): Promise<LibraryMetadata> {
    return invoke<LibraryMetadata>('save_trip_metadata', { tripKey, name, note });
  },

  addTripBookmark(
    tripKey: string,
    tSec: number,
    label: string,
  ): Promise<LibraryMetadata> {
    return invoke<LibraryMetadata>('add_trip_bookmark', { tripKey, tSec, label });
  },

  deleteTripBookmark(bookmarkId: string): Promise<LibraryMetadata> {
    return invoke<LibraryMetadata>('delete_trip_bookmark', { bookmarkId });
  },

  archiveTripToFolder(tripId: string, destDir: string): Promise<ArchiveTripResult> {
    return invoke<ArchiveTripResult>('archive_trip_to_folder', { tripId, destDir });
  },
};

export async function pickArchiveFolder(): Promise<string | null> {
  const selected = await open({
    directory: true,
    multiple: false,
    title: 'Choose Destination Folder to Archive Trip',
  });
  if (typeof selected === 'string' && selected.trim().length > 0) {
    return selected;
  }
  return null;
}

export async function pickExportPath(
  defaultName: string,
  kind: 'mp4' | 'gpx',
): Promise<string | null> {
  const selected = await save({
    defaultPath: defaultName,
    title: kind === 'mp4' ? 'Export Dashcam Clip (MP4)' : 'Export Trip Route (GPX)',
    filters:
      kind === 'mp4'
        ? [{ name: 'MP4 Video', extensions: ['mp4'] }]
        : [{ name: 'GPX Track', extensions: ['gpx'] }],
  });
  if (typeof selected === 'string' && selected.trim().length > 0) {
    return selected;
  }
  return null;
}

export async function pickDcimFolder(): Promise<string | null> {
  const selected = await open({
    directory: true,
    multiple: false,
    title: 'Select DDPAI DCIM Folder',
  });
  if (typeof selected === 'string' && selected.trim().length > 0) {
    return selected;
  }
  return null;
}
