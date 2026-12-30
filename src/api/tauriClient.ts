import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import type {
  AppSettings,
  DriveCatalog,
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
};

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
