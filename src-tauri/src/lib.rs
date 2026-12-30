pub mod exporter;
pub mod gps_parser;
pub mod indexer;
pub mod library;
pub mod media_server;
pub mod models;
pub mod mp4_duration;
pub mod osm_cache;
pub mod settings;

use crate::media_server::{start_media_server, MediaServerHandle};
use crate::models::{
    AppSettings, ArchiveTripResult, DriveCatalog, ExportClipRequest, ExportClipResult,
    ExportGpxResult, LibraryMetadata, OsmCellData, TripDetail,
};
use crate::osm_cache::OsmCacheService;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::sync::RwLock;

pub struct AppState {
    pub media_server: MediaServerHandle,
    pub osm_cache: Arc<OsmCacheService>,
    pub trips_cache: RwLock<HashMap<String, TripDetail>>,
    pub settings_path: PathBuf,
    pub settings_lock: Mutex<()>,
    pub library_path: PathBuf,
    pub library_lock: Mutex<()>,
}

#[tauri::command]
fn detect_dcim_drives() -> Vec<String> {
    indexer::detect_ddpai_drives()
}

#[tauri::command]
async fn load_dcim_catalog(
    dcim_root: String,
    state: tauri::State<'_, AppState>,
) -> Result<DriveCatalog, String> {
    let root_path = PathBuf::from(&dcim_root);
    if !root_path.is_dir() {
        return Err(format!("DCIM directory does not exist: {dcim_root}"));
    }

    let base_url = state.media_server.base_url.clone();
    let token = state.media_server.token.clone();
    let root_for_index = root_path.clone();

    let (catalog, trips_map) = tokio::task::spawn_blocking(move || {
        indexer::index_dcim(&root_for_index, &base_url, &token)
    })
    .await
    .map_err(|e| format!("Indexer task failed: {e}"))??;

    state.media_server.set_dcim_root(root_path);

    let mut cache = state.trips_cache.write().await;
    *cache = trips_map;

    Ok(catalog)
}

#[tauri::command]
async fn get_trip_detail(
    trip_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<TripDetail, String> {
    let cache = state.trips_cache.read().await;
    cache
        .get(&trip_id)
        .cloned()
        .ok_or_else(|| format!("Trip not found: {trip_id}"))
}

#[tauri::command]
async fn get_osm_cell(
    cell_x: i32,
    cell_y: i32,
    state: tauri::State<'_, AppState>,
) -> Result<OsmCellData, String> {
    Ok(state.osm_cache.get_cell(cell_x, cell_y).await)
}

#[tauri::command]
fn load_settings(state: tauri::State<'_, AppState>) -> AppSettings {
    let _guard = state.settings_lock.lock().unwrap_or_else(|e| e.into_inner());
    settings::load_settings(&state.settings_path)
}

#[tauri::command]
fn save_settings(
    settings: AppSettings,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let _guard = state.settings_lock.lock().unwrap_or_else(|e| e.into_inner());
    settings::save_settings(&state.settings_path, &settings)
}

#[tauri::command]
async fn export_clip_range(
    req: ExportClipRequest,
    state: tauri::State<'_, AppState>,
) -> Result<ExportClipResult, String> {
    let dcim_root = state
        .media_server
        .dcim_root()
        .ok_or_else(|| "No DCIM folder is currently loaded.".to_string())?;
    let trip = {
        let cache = state.trips_cache.read().await;
        cache
            .get(&req.trip_id)
            .cloned()
            .ok_or_else(|| format!("Trip not found: {}", req.trip_id))?
    };

    tokio::task::spawn_blocking(move || exporter::export_clip_range_blocking(&dcim_root, &trip, &req))
        .await
        .map_err(|e| format!("Export task failed: {e}"))?
}

#[tauri::command]
async fn export_trip_gpx(
    trip_id: String,
    output_path: String,
    state: tauri::State<'_, AppState>,
) -> Result<ExportGpxResult, String> {
    let trip = {
        let cache = state.trips_cache.read().await;
        cache
            .get(&trip_id)
            .cloned()
            .ok_or_else(|| format!("Trip not found: {trip_id}"))?
    };

    tokio::task::spawn_blocking(move || exporter::export_trip_gpx_blocking(&trip, &output_path))
        .await
        .map_err(|e| format!("GPX export task failed: {e}"))?
}

#[tauri::command]
fn load_library_metadata(state: tauri::State<'_, AppState>) -> LibraryMetadata {
    let _guard = state.library_lock.lock().unwrap_or_else(|e| e.into_inner());
    library::load_library(&state.library_path)
}

#[tauri::command]
fn save_trip_metadata(
    trip_key: String,
    name: Option<String>,
    note: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<LibraryMetadata, String> {
    let _guard = state.library_lock.lock().unwrap_or_else(|e| e.into_inner());
    library::save_trip_metadata(&state.library_path, &trip_key, name, note)
}

#[tauri::command]
fn add_trip_bookmark(
    trip_key: String,
    t_sec: f64,
    label: String,
    state: tauri::State<'_, AppState>,
) -> Result<LibraryMetadata, String> {
    let _guard = state.library_lock.lock().unwrap_or_else(|e| e.into_inner());
    library::add_bookmark(&state.library_path, &trip_key, t_sec, label)
}

#[tauri::command]
fn delete_trip_bookmark(
    bookmark_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<LibraryMetadata, String> {
    let _guard = state.library_lock.lock().unwrap_or_else(|e| e.into_inner());
    library::delete_bookmark(&state.library_path, &bookmark_id)
}

#[tauri::command]
async fn archive_trip_to_folder(
    trip_id: String,
    dest_dir: String,
    state: tauri::State<'_, AppState>,
) -> Result<ArchiveTripResult, String> {
    let dcim_root = state
        .media_server
        .dcim_root()
        .ok_or_else(|| "No DCIM folder is currently loaded.".to_string())?;
    let trip = {
        let cache = state.trips_cache.read().await;
        cache
            .get(&trip_id)
            .cloned()
            .ok_or_else(|| format!("Trip not found: {trip_id}"))?
    };
    let custom_name = {
        let _guard = state.library_lock.lock().unwrap_or_else(|e| e.into_inner());
        let meta = library::load_library(&state.library_path);
        meta.trip_names.get(&trip.summary.start_local_iso).cloned()
    };
    let dest_parent = PathBuf::from(dest_dir.trim());

    tokio::task::spawn_blocking(move || {
        library::archive_trip_blocking(&dcim_root, &trip, &dest_parent, custom_name.as_deref())
    })
    .await
    .map_err(|e| format!("Archive task failed: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let rt = tokio::runtime::Runtime::new().expect("failed to create tokio runtime");

    let osm_cache_dir = dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("ddpai-drive-world")
        .join("osm-cache");

    let config_dir = dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("ddpai-drive-world");
    let settings_path = config_dir.join("settings.json");
    let library_path = config_dir.join("library.json");

    let media_server = rt
        .block_on(start_media_server(None))
        .expect("failed to start loopback media server");

    let osm_cache = Arc::new(OsmCacheService::new(osm_cache_dir));

    let app_state = AppState {
        media_server,
        osm_cache,
        trips_cache: RwLock::new(HashMap::new()),
        settings_path,
        settings_lock: Mutex::new(()),
        library_path,
        library_lock: Mutex::new(()),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            detect_dcim_drives,
            load_dcim_catalog,
            get_trip_detail,
            get_osm_cell,
            load_settings,
            save_settings,
            export_clip_range,
            export_trip_gpx,
            load_library_metadata,
            save_trip_metadata,
            add_trip_bookmark,
            delete_trip_bookmark,
            archive_trip_to_folder,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
