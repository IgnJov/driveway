use crate::models::{OsmBuilding, OsmCellData, OsmRoad};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;

/// Fixed degree size per grid cell (~750 m at equatorial latitudes).
pub const CELL_DEG: f64 = 0.00675;

const DEFAULT_OVERPASS_URLS: &[&str] = &[
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
];

/// Converts `(lat, lon)` to integer cell indices `(cell_x, cell_y)` where
/// `cell_x` corresponds to longitude and `cell_y` corresponds to latitude.
pub fn lat_lon_to_cell(lat: f64, lon: f64) -> (i32, i32) {
    let cell_x = (lon / CELL_DEG).floor() as i32;
    let cell_y = (lat / CELL_DEG).floor() as i32;
    (cell_x, cell_y)
}

/// Returns `(south, west, north, east)` bounds in decimal degrees for a cell.
pub fn cell_bounds(cell_x: i32, cell_y: i32) -> (f64, f64, f64, f64) {
    let south = cell_y as f64 * CELL_DEG;
    let west = cell_x as f64 * CELL_DEG;
    let north = (cell_y + 1) as f64 * CELL_DEG;
    let east = (cell_x + 1) as f64 * CELL_DEG;
    (south, west, north, east)
}

pub struct OsmCacheService {
    cache_dir: PathBuf,
    overpass_urls: Vec<String>,
    client: reqwest::Client,
    semaphore: Arc<Semaphore>,
    next_mirror: AtomicUsize,
}

impl OsmCacheService {
    pub fn new(cache_dir: PathBuf) -> Self {
        Self::with_mirrors(
            cache_dir,
            DEFAULT_OVERPASS_URLS
                .iter()
                .map(|url| (*url).to_string())
                .collect(),
            Duration::from_secs(5),
            Duration::from_secs(15),
        )
    }

    pub fn with_config(
        cache_dir: PathBuf,
        overpass_url: String,
        connect_timeout: Duration,
        request_timeout: Duration,
    ) -> Self {
        Self::with_mirrors(
            cache_dir,
            vec![overpass_url],
            connect_timeout,
            request_timeout,
        )
    }

    pub fn with_mirrors(
        cache_dir: PathBuf,
        urls: Vec<String>,
        connect_timeout: Duration,
        request_timeout: Duration,
    ) -> Self {
        let client = reqwest::Client::builder()
            .connect_timeout(connect_timeout)
            .timeout(request_timeout)
            .user_agent("ddpai-drive-world/0.1")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            cache_dir,
            overpass_urls: urls,
            client,
            semaphore: Arc::new(Semaphore::new(1)),
            next_mirror: AtomicUsize::new(0),
        }
    }

    fn cell_path(&self, cell_x: i32, cell_y: i32) -> PathBuf {
        self.cache_dir.join(format!("cell_v2_{cell_x}_{cell_y}.json"))
    }

    fn read_cached(&self, cell_x: i32, cell_y: i32) -> Option<OsmCellData> {
        let path = self.cell_path(cell_x, cell_y);
        let raw = std::fs::read_to_string(path).ok()?;
        let parsed: OsmCellData = serde_json::from_str(&raw).ok()?;
        if parsed.offline_fallback {
            return None;
        }
        Some(parsed)
    }

    fn write_cached(&self, data: &OsmCellData) {
        if data.offline_fallback {
            return;
        }
        if std::fs::create_dir_all(&self.cache_dir).is_err() {
            return;
        }
        let Ok(json) = serde_json::to_string(data) else {
            return;
        };
        let target = self.cell_path(data.cell_x, data.cell_y);
        let tmp = self.cache_dir.join(format!(
            "cell_v2_{}_{}.{}.json.tmp",
            data.cell_x,
            data.cell_y,
            uuid::Uuid::new_v4()
        ));
        if std::fs::write(&tmp, json.as_bytes()).is_ok() {
            if std::fs::rename(&tmp, &target).is_err() {
                let _ = std::fs::remove_file(&tmp);
            }
        }
    }

    fn offline_fallback_cell(cell_x: i32, cell_y: i32) -> OsmCellData {
        OsmCellData {
            cell_x,
            cell_y,
            offline_fallback: true,
            buildings: Vec::new(),
            roads: Vec::new(),
            waters: Vec::new(),
            parks: Vec::new(),
        }
    }

    pub async fn get_cell(&self, cell_x: i32, cell_y: i32) -> OsmCellData {
        if let Some(cached) = self.read_cached(cell_x, cell_y) {
            return cached;
        }

        // Single-flight limit so Overpass is hit by at most one request at a time.
        let Ok(_permit) = self.semaphore.acquire().await else {
            return Self::offline_fallback_cell(cell_x, cell_y);
        };

        // Re-check disk cache in case a queued request just populated this cell.
        if let Some(cached) = self.read_cached(cell_x, cell_y) {
            return cached;
        }

        let (south, west, north, east) = cell_bounds(cell_x, cell_y);
        let query = format!(
            "[out:json][timeout:12];(\
             way[\"building\"]({south:.6},{west:.6},{north:.6},{east:.6});\
             way[\"highway\"][\"highway\"!~\"footway|path|steps\"]({south:.6},{west:.6},{north:.6},{east:.6});\
             way[\"waterway\"]({south:.6},{west:.6},{north:.6},{east:.6});\
             way[\"natural\"=\"water\"]({south:.6},{west:.6},{north:.6},{east:.6});\
             way[\"leisure\"=\"park\"]({south:.6},{west:.6},{north:.6},{east:.6});\
             );out body;>;out skel qt;"
        );

        if self.overpass_urls.is_empty() {
            return Self::offline_fallback_cell(cell_x, cell_y);
        }

        let start_idx = self.next_mirror.fetch_add(1, Ordering::Relaxed);
        for i in 0..self.overpass_urls.len() {
            let url = &self.overpass_urls[(start_idx + i) % self.overpass_urls.len()];
            let Ok(resp) = self
                .client
                .post(url)
                .form(&[("data", query.as_str())])
                .send()
                .await
            else {
                continue;
            };
            if !resp.status().is_success() {
                continue;
            }
            let Ok(overpass) = resp.json::<OverpassResponse>().await else {
                continue;
            };

            let cell = parse_overpass_response(cell_x, cell_y, overpass);
            self.write_cached(&cell);
            return cell;
        }

        Self::offline_fallback_cell(cell_x, cell_y)
    }
}

#[derive(Deserialize)]
struct OverpassResponse {
    #[serde(default)]
    elements: Vec<OverpassElement>,
}

#[derive(Deserialize)]
struct OverpassElement {
    #[serde(rename = "type")]
    kind: String,
    id: u64,
    lat: Option<f64>,
    lon: Option<f64>,
    #[serde(default)]
    nodes: Vec<u64>,
    #[serde(default)]
    tags: HashMap<String, String>,
}

fn parse_building_height(tags: &HashMap<String, String>, way_id: u64) -> f32 {
    if let Some(h_raw) = tags.get("height") {
        let cleaned = h_raw
            .trim()
            .trim_end_matches('m')
            .trim_end_matches("meters")
            .trim();
        if let Ok(h) = cleaned.parse::<f32>() {
            if h.is_finite() && h > 1.0 {
                return h.clamp(3.0, 120.0);
            }
        }
    }
    if let Some(levels_raw) = tags.get("building:levels") {
        if let Ok(levels) = levels_raw.trim().parse::<f32>() {
            if levels.is_finite() && levels > 0.0 {
                return (levels * 3.5).clamp(3.5, 120.0);
            }
        }
    }
    // Deterministic height between 8 and 18 m from way id hash.
    8.0 + ((way_id % 11) as f32)
}

fn road_width_for_class(class: &str) -> f32 {
    match class {
        "motorway" | "trunk" => 12.0,
        "motorway_link" | "trunk_link" => 6.5,
        "primary" | "primary_link" => 10.0,
        "secondary" | "secondary_link" => 8.5,
        "tertiary" | "tertiary_link" => 7.0,
        "residential" | "living_street" | "unclassified" => 6.0,
        "service" => 4.0,
        _ => 5.5,
    }
}

fn parse_road_layer(tags: &HashMap<String, String>) -> (i8, bool, bool) {
    let is_bridge = tags
        .get("bridge")
        .map(|v| {
            let trimmed = v.trim();
            !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("no")
        })
        .unwrap_or(false);
    let is_tunnel = tags
        .get("tunnel")
        .map(|v| {
            let trimmed = v.trim();
            !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("no")
        })
        .unwrap_or(false);

    let layer = tags
        .get("layer")
        .and_then(|raw| raw.split(';').next())
        .and_then(|seg| seg.trim().parse::<i32>().ok())
        .map(|n| n.clamp(-5, 5) as i8)
        .unwrap_or_else(|| {
            if is_bridge {
                1
            } else if is_tunnel {
                -1
            } else {
                0
            }
        });

    (layer, is_bridge, is_tunnel)
}

fn parse_overpass_response(cell_x: i32, cell_y: i32, resp: OverpassResponse) -> OsmCellData {
    let mut nodes: HashMap<u64, [f64; 2]> = HashMap::new();
    for el in &resp.elements {
        if el.kind == "node" {
            if let (Some(lat), Some(lon)) = (el.lat, el.lon) {
                nodes.insert(el.id, [lat, lon]);
            }
        }
    }

    let mut buildings = Vec::new();
    let mut roads = Vec::new();
    let mut waters = Vec::new();
    let mut parks = Vec::new();

    for el in resp.elements {
        if el.kind != "way" || el.nodes.len() < 2 {
            continue;
        }
        let coords: Vec<[f64; 2]> = el
            .nodes
            .iter()
            .filter_map(|id| nodes.get(id).copied())
            .collect();
        if coords.len() < 2 {
            continue;
        }

        if el.tags.contains_key("building") && coords.len() >= 3 {
            buildings.push(OsmBuilding {
                footprint: coords,
                height_m: parse_building_height(&el.tags, el.id),
                palette_idx: (el.id % 6) as u8,
            });
        } else if let Some(class) = el.tags.get("highway") {
            let width_m = road_width_for_class(class);
            let (layer, is_bridge, is_tunnel) = parse_road_layer(&el.tags);
            roads.push(OsmRoad {
                points: coords,
                name: el.tags.get("name").cloned(),
                class: class.clone(),
                width_m,
                layer,
                is_bridge,
                is_tunnel,
            });
        } else if el.tags.contains_key("waterway")
            || el.tags.get("natural").map(String::as_str) == Some("water")
        {
            waters.push(coords);
        } else if el.tags.get("leisure").map(String::as_str) == Some("park") {
            parks.push(coords);
        }
    }

    OsmCellData {
        cell_x,
        cell_y,
        offline_fallback: false,
        buildings,
        roads,
        waters,
        parks,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn temp_cache_dir() -> PathBuf {
        std::env::temp_dir().join(format!("ddpai_osm_cache_test_{}", Uuid::new_v4()))
    }

    #[test]
    fn test_lat_lon_to_cell_and_bounds() {
        let (cx, cy) = lat_lon_to_cell(-6.131, 106.690);
        let (south, west, north, east) = cell_bounds(cx, cy);
        assert!(south <= -6.131 && -6.131 < north);
        assert!(west <= 106.690 && 106.690 < east);
        assert!(((north - south) - CELL_DEG).abs() < 1e-9);
        assert!(((east - west) - CELL_DEG).abs() < 1e-9);
    }

    #[tokio::test]
    async fn test_osm_cache_disk_hit_skips_network() {
        let cache_dir = temp_cache_dir();
        std::fs::create_dir_all(&cache_dir).unwrap();

        let expected = OsmCellData {
            cell_x: 15805,
            cell_y: -909,
            offline_fallback: false,
            buildings: vec![OsmBuilding {
                footprint: vec![[-6.13, 106.69], [-6.13, 106.691], [-6.131, 106.691]],
                height_m: 12.0,
                palette_idx: 2,
            }],
            roads: Vec::new(),
            waters: Vec::new(),
            parks: Vec::new(),
        };

        let file_path = cache_dir.join("cell_v2_15805_-909.json");
        std::fs::write(&file_path, serde_json::to_string(&expected).unwrap()).unwrap();

        // Point to an unreachable URL to verify network is never touched.
        let service = OsmCacheService::with_config(
            cache_dir.clone(),
            "http://127.0.0.1:1/unreachable".to_string(),
            Duration::from_millis(200),
            Duration::from_millis(500),
        );

        let actual = service.get_cell(15805, -909).await;
        assert!(!actual.offline_fallback);
        assert_eq!(actual.buildings.len(), 1);
        assert_eq!(actual.buildings[0].palette_idx, 2);

        let _ = std::fs::remove_dir_all(cache_dir);
    }

    #[tokio::test]
    async fn test_osm_cache_returns_offline_fallback_on_timeout() {
        let cache_dir = temp_cache_dir();

        // Bind a closed local port so connection fails immediately without hanging.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let closed_port = listener.local_addr().unwrap().port();
        drop(listener);

        let service = OsmCacheService::with_config(
            cache_dir.clone(),
            format!("http://127.0.0.1:{closed_port}/api/interpreter"),
            Duration::from_millis(300),
            Duration::from_millis(500),
        );

        let cell = service.get_cell(100, -200).await;
        assert!(cell.offline_fallback);
        assert_eq!(cell.cell_x, 100);
        assert_eq!(cell.cell_y, -200);
        assert!(cell.buildings.is_empty());

        // Offline fallback responses must NEVER be persisted to disk.
        assert!(!cache_dir.join("cell_v2_100_-200.json").exists());

        let _ = std::fs::remove_dir_all(cache_dir);
    }

    #[tokio::test]
    async fn test_osm_cache_tries_fallback_mirror_before_offline() {
        use std::io::{Read, Write};

        let cache_dir = temp_cache_dir();

        // Bind a closed local port for the unreachable first mirror.
        let closed_listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let closed_port = closed_listener.local_addr().unwrap().port();
        drop(closed_listener);
        let unreachable_url = format!("http://127.0.0.1:{closed_port}/api/interpreter");

        // Local mock HTTP server returning a valid Overpass JSON payload.
        let mock_listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let mock_port = mock_listener.local_addr().unwrap().port();
        let url_good = format!("http://127.0.0.1:{mock_port}/api/interpreter");

        let server_handle = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = mock_listener.accept() {
                let mut buf = [0u8; 4096];
                let _ = stream.read(&mut buf);
                let body = r#"{"elements":[{"type":"node","id":1,"lat":0.135,"lon":0.0675},{"type":"node","id":2,"lat":0.135,"lon":0.0680},{"type":"node","id":3,"lat":0.136,"lon":0.0680},{"type":"way","id":10,"nodes":[1,2,3],"tags":{"building":"yes","height":"12"}}]}"#;
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(response.as_bytes());
                let _ = stream.flush();
            }
        });

        let service = OsmCacheService::with_mirrors(
            cache_dir.clone(),
            vec![unreachable_url, url_good],
            Duration::from_millis(300),
            Duration::from_millis(1000),
        );

        let res = service.get_cell(10, 20).await;
        assert!(!res.offline_fallback);
        assert_eq!(res.cell_x, 10);
        assert_eq!(res.cell_y, 20);
        assert_eq!(res.buildings.len(), 1);
        assert!(cache_dir.join("cell_v2_10_20.json").exists());

        let _ = server_handle.join();
        let _ = std::fs::remove_dir_all(cache_dir);
    }

    #[test]
    fn test_parse_overpass_extracts_layer_bridge_tunnel() {
        let json = r#"{
            "elements": [
                {"type":"node","id":1,"lat":0.0,"lon":0.0},
                {"type":"node","id":2,"lat":0.001,"lon":0.001},
                {"type":"way","id":101,"nodes":[1,2],"tags":{"highway":"primary","bridge":"yes"}},
                {"type":"way","id":102,"nodes":[1,2],"tags":{"highway":"primary","tunnel":"yes"}},
                {"type":"way","id":103,"nodes":[1,2],"tags":{"highway":"secondary","layer":"-2"}},
                {"type":"way","id":104,"nodes":[1,2],"tags":{"highway":"motorway","layer":"99"}},
                {"type":"way","id":105,"nodes":[1,2],"tags":{"highway":"residential","layer":"abc"}},
                {"type":"way","id":106,"nodes":[1,2],"tags":{"highway":"trunk","layer":"1;2"}}
            ]
        }"#;
        let resp: OverpassResponse = serde_json::from_str(json).unwrap();
        let cell = parse_overpass_response(0, 0, resp);
        assert_eq!(cell.roads.len(), 6);

        let tuple = |r: &OsmRoad| (r.layer, r.is_bridge, r.is_tunnel);
        assert_eq!(tuple(&cell.roads[0]), (1, true, false));
        assert_eq!(tuple(&cell.roads[1]), (-1, false, true));
        assert_eq!(tuple(&cell.roads[2]), (-2, false, false));
        assert_eq!(tuple(&cell.roads[3]), (5, false, false));
        assert_eq!(tuple(&cell.roads[4]), (0, false, false));
        assert_eq!(tuple(&cell.roads[5]), (1, false, false));
    }

    #[tokio::test]
    async fn test_osm_cache_round_robin_mirrors_and_concurrency() {
        use std::io::{Read, Write};
        use std::sync::Mutex;

        let cache_dir = temp_cache_dir();
        let hits = Arc::new(Mutex::new(Vec::<&'static str>::new()));

        let spawn_mock = |label: &'static str, hits_ref: Arc<Mutex<Vec<&'static str>>>| {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let url = format!("http://127.0.0.1:{port}/api/interpreter");
            let handle = std::thread::spawn(move || {
                if let Ok((mut stream, _)) = listener.accept() {
                    let mut buf = [0u8; 4096];
                    let _ = stream.read(&mut buf);
                    hits_ref.lock().unwrap().push(label);
                    let body = r#"{"elements":[]}"#;
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(response.as_bytes());
                    let _ = stream.flush();
                }
            });
            (url, handle)
        };

        let (url_a, h_a) = spawn_mock("A", Arc::clone(&hits));
        let (url_b, h_b) = spawn_mock("B", Arc::clone(&hits));

        let service = OsmCacheService::with_mirrors(
            cache_dir.clone(),
            vec![url_a, url_b],
            Duration::from_millis(300),
            Duration::from_millis(1000),
        );

        let c1 = service.get_cell(1, 1).await;
        let c2 = service.get_cell(2, 2).await;
        assert!(!c1.offline_fallback && !c2.offline_fallback);

        let _ = h_a.join();
        let _ = h_b.join();
        let recorded = hits.lock().unwrap().clone();
        assert_eq!(recorded, vec!["A", "B"]);

        let _ = std::fs::remove_dir_all(cache_dir);
    }
}
