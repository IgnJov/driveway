use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveCatalog {
    pub dcim_root: String,
    pub media_base_url: String,
    pub media_token: String,
    pub trips: Vec<TripSummary>,
    pub total_clips: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TripSummary {
    pub id: String,
    pub index: usize,
    pub start_local_iso: String,
    pub end_local_iso: String,
    pub duration_sec: f64,
    pub distance_km: f64,
    pub max_speed_kmh: f64,
    pub clip_count: usize,
    pub has_gps: bool,
    pub overview_path: Vec<[f64; 3]>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TripDetail {
    pub summary: TripSummary,
    pub clips: Vec<ClipEntry>,
    pub gps_samples: Vec<GpsSample>,
    pub gsensor_samples: Vec<GsensorSample>,
    pub median_gravity: f64,
    pub event_pins: Vec<EventPin>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipEntry {
    pub id: String,
    pub front_rel_path: String,
    pub rear_rel_path: Option<String>,
    pub start_local_iso: String,
    pub trip_offset_sec: f64,
    pub duration_sec: f64,
    pub has_gps: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpsSample {
    pub t_sec: f64,
    pub lat: f64,
    pub lon: f64,
    pub speed_kmh: f64,
    pub heading_deg: f64,
    pub valid: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GsensorSample {
    pub t_sec: f64,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub norm_delta_g: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventPin {
    pub id: String,
    pub t_sec: f64,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub front_photo_rel_path: Option<String>,
    pub rear_photo_rel_path: Option<String>,
    pub label: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OsmCellKey {
    pub cell_x: i32,
    pub cell_y: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OsmCellData {
    pub cell_x: i32,
    pub cell_y: i32,
    pub offline_fallback: bool,
    pub buildings: Vec<OsmBuilding>,
    pub roads: Vec<OsmRoad>,
    pub waters: Vec<Vec<[f64; 2]>>,
    pub parks: Vec<Vec<[f64; 2]>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OsmBuilding {
    pub footprint: Vec<[f64; 2]>,
    pub height_m: f32,
    pub palette_idx: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OsmRoad {
    pub points: Vec<[f64; 2]>,
    pub name: Option<String>,
    pub class: String,
    pub width_m: f32,
    #[serde(default)]
    pub layer: i8,
    #[serde(default)]
    pub is_bridge: bool,
    #[serde(default)]
    pub is_tunnel: bool,
}

fn default_map_quality() -> String {
    "full".to_string()
}

fn default_stream_quality() -> String {
    "1080p".to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub layout: String,
    pub split_pct: u8,
    pub pip_pos: String,
    pub car_style: String,
    pub lighting_mood: String,
    pub camera_mode: String,
    pub tilt_shift_enabled: bool,
    pub bump_threshold_g: f64,
    pub last_dcim_root: Option<String>,
    #[serde(default = "default_map_quality")]
    pub map_quality: String,
    #[serde(default = "default_stream_quality")]
    pub stream_quality: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            layout: "footage".to_string(),
            split_pct: 68,
            pip_pos: "tr".to_string(),
            car_style: "van".to_string(),
            lighting_mood: "auto".to_string(),
            camera_mode: "isometric".to_string(),
            tilt_shift_enabled: true,
            bump_threshold_g: 0.35,
            last_dcim_root: None,
            map_quality: default_map_quality(),
            stream_quality: default_stream_quality(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_models_serialize_camel_case() {
        let s = AppSettings::default();
        let json = serde_json::to_string(&s).expect("serialize AppSettings");
        assert!(json.contains("\"splitPct\":68"), "got: {json}");
        assert!(json.contains("\"tiltShiftEnabled\":true"), "got: {json}");
        assert!(json.contains("\"mapQuality\":\"full\""), "got: {json}");
        assert!(json.contains("\"streamQuality\":\"1080p\""), "got: {json}");
    }

    #[test]
    fn test_settings_deserializes_legacy_json_without_quality_fields() {
        let legacy = r#"{"layout":"footage","splitPct":68,"pipPos":"tr","carStyle":"van","lightingMood":"auto","cameraMode":"isometric","tiltShiftEnabled":true,"bumpThresholdG":0.35,"lastDcimRoot":null}"#;
        let s: AppSettings = serde_json::from_str(legacy).expect("deserialize legacy AppSettings");
        assert_eq!(s.map_quality, "full");
        assert_eq!(s.stream_quality, "1080p");
    }

    #[test]
    fn test_osm_road_deserializes_legacy_json_without_layer_fields() {
        let legacy = r#"{"points":[[-6.29,106.79],[-6.29,106.78]],"name":"Tol JORR","class":"motorway","widthM":12.0}"#;
        let road: OsmRoad = serde_json::from_str(legacy).expect("deserialize legacy OsmRoad");
        assert_eq!(road.layer, 0);
        assert!(!road.is_bridge);
        assert!(!road.is_tunnel);
    }
}
