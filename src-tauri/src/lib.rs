pub mod gps_parser;
pub mod indexer;
pub mod media_server;
pub mod models;
pub mod osm_cache;
pub mod settings;
pub mod mp4_duration;

use axum::{
    body::Body,
    extract::{Path as AxumPath, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use serde::Serialize;
use std::io::SeekFrom;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tower_http::cors::CorsLayer;
use uuid::Uuid;

#[derive(Clone)]
struct M0State {
    token: String,
    clip_paths: Vec<PathBuf>,
    base_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct M0ClipInfo {
    urls: Vec<String>,
    names: Vec<String>,
    dcim_found: bool,
}

fn find_two_consecutive_front_clips() -> Vec<PathBuf> {
    let dir = PathBuf::from(r"D:\DCIM\200video\front");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return vec![];
    };
    let mut files: Vec<PathBuf> = entries
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| {
            p.extension()
                .and_then(|s| s.to_str())
                .map(|s| s.eq_ignore_ascii_case("mp4"))
                .unwrap_or(false)
        })
        .collect();
    files.sort();
    // Prefer two consecutive clips (usually adjacent in sorted list with similar timestamp).
    files.into_iter().take(2).collect()
}

fn parse_range_header(range_val: &str, file_size: u64) -> Option<(u64, u64)> {
    let s = range_val.strip_prefix("bytes=")?;
    let (start_s, end_s) = s.split_once('-')?;
    if start_s.is_empty() {
        let suffix: u64 = end_s.parse().ok()?;
        let start = file_size.saturating_sub(suffix);
        return Some((start, file_size.saturating_sub(1)));
    }
    let start: u64 = start_s.parse().ok()?;
    let end: u64 = if end_s.is_empty() {
        file_size.saturating_sub(1)
    } else {
        end_s.parse().ok()?
    };
    if start >= file_size || end < start {
        return None;
    }
    Some((start, end.min(file_size - 1)))
}

async fn serve_m0_clip(
    State(state): State<Arc<M0State>>,
    AxumPath((token, idx)): AxumPath<(String, usize)>,
    headers: HeaderMap,
) -> Response {
    if token != state.token {
        return (StatusCode::FORBIDDEN, "Invalid token").into_response();
    }
    let Some(path) = state.clip_paths.get(idx) else {
        return (StatusCode::NOT_FOUND, "Clip not found").into_response();
    };
    let Ok(mut file) = tokio::fs::File::open(path).await else {
        return (StatusCode::NOT_FOUND, "Unable to open clip").into_response();
    };
    let Ok(meta) = file.metadata().await else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "stat failed").into_response();
    };
    let file_size = meta.len();

    if let Some(range_hdr) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        let Some((start, end)) = parse_range_header(range_hdr, file_size) else {
            return (
                StatusCode::RANGE_NOT_SATISFIABLE,
                [(header::CONTENT_RANGE, format!("bytes */{file_size}"))],
                "Range not satisfiable",
            )
                .into_response();
        };
        let len = end - start + 1;
        if file.seek(SeekFrom::Start(start)).await.is_err() {
            return (StatusCode::INTERNAL_SERVER_ERROR, "seek failed").into_response();
        }
        let stream_file = file.take(len);
        let reader_stream = tokio_util::io::ReaderStream::with_capacity(stream_file, 64 * 1024);
        let body = Body::from_stream(reader_stream);
        return (
            StatusCode::PARTIAL_CONTENT,
            [
                (header::CONTENT_TYPE, "video/mp4".to_string()),
                (header::ACCEPT_RANGES, "bytes".to_string()),
                (header::CONTENT_RANGE, format!("bytes {start}-{end}/{file_size}")),
                (header::CONTENT_LENGTH, len.to_string()),
            ],
            body,
        )
            .into_response();
    }

    let body = Body::from_stream(tokio_util::io::ReaderStream::with_capacity(file, 64 * 1024));
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "video/mp4".to_string()),
            (header::ACCEPT_RANGES, "bytes".to_string()),
            (header::CONTENT_LENGTH, file_size.to_string()),
        ],
        body,
    )
        .into_response()
}

#[tauri::command]
fn get_m0_clips(state: tauri::State<'_, Arc<M0State>>) -> M0ClipInfo {
    let urls = (0..state.clip_paths.len())
        .map(|i| format!("{}/{}/clip/{}", state.base_url, state.token, i))
        .collect();
    let names = state
        .clip_paths
        .iter()
        .map(|p| {
            p.file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("unknown.mp4")
                .to_string()
        })
        .collect();
    M0ClipInfo {
        dcim_found: !state.clip_paths.is_empty(),
        urls,
        names,
    }
}

async fn start_m0_server(clip_paths: Vec<PathBuf>) -> Result<Arc<M0State>, String> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("bind failed: {e}"))?;
    let addr = listener
        .local_addr()
        .map_err(|e| format!("local_addr failed: {e}"))?;
    let base_url = format!("http://127.0.0.1:{}", addr.port());
    let token = Uuid::new_v4().to_string();
    let state = Arc::new(M0State {
        token,
        clip_paths,
        base_url,
    });

    let app = Router::new()
        .route("/:token/clip/:idx", get(serve_m0_clip))
        .layer(CorsLayer::permissive())
        .with_state(state.clone());

    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    Ok(state)
}

#[tauri::command]
fn report_m0_result(payload: String, app: tauri::AppHandle) {
    println!("[M0-HEVC-RESULT] {payload}");
    let _ = std::fs::write(
        std::env::temp_dir().join("ddpai_m0_result.json"),
        payload.as_bytes(),
    );
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    let clips = find_two_consecutive_front_clips();
    let m0_state = rt
        .block_on(start_m0_server(clips))
        .expect("start milestone 0 media server");

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(m0_state)
        .invoke_handler(tauri::generate_handler![get_m0_clips, report_m0_result])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
