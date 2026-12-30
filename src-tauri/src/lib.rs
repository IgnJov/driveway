pub mod gps_parser;
pub mod indexer;
pub mod media_server;
pub mod models;
pub mod mp4_duration;
pub mod osm_cache;
pub mod settings;

use crate::media_server::{start_media_server, MediaServerHandle};
use crate::models::{AppSettings, DriveCatalog, OsmCellData, TripDetail};
use crate::osm_cache::OsmCacheService;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::RwLock;

pub struct AppState {
    pub media_server: MediaServerHandle,
    pub osm_cache: Arc<OsmCacheService>,
    pub trips_cache: RwLock<HashMap<String, TripDetail>>,
    pub settings_path: PathBuf,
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
    settings::load_settings(&state.settings_path)
}

#[tauri::command]
fn save_settings(
    settings: AppSettings,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    settings::save_settings(&state.settings_path, &settings)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let rt = tokio::runtime::Runtime::new().expect("failed to create tokio runtime");

    let osm_cache_dir = dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("ddpai-drive-world")
        .join("osm-cache");

    let settings_path = dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("ddpai-drive-world")
        .join("settings.json");

    let media_server = rt
        .block_on(start_media_server(None))
        .expect("failed to start loopback media server");

    let osm_cache = Arc::new(OsmCacheService::new(osm_cache_dir));

    let app_state = AppState {
        media_server,
        osm_cache,
        trips_cache: RwLock::new(HashMap::new()),
        settings_path,
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            detect_dcim_drives,
            load_dcim_catalog,
            get_trip_detail,
            get_osm_cell,
            load_settings,
            save_settings,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
