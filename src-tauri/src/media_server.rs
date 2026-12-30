use axum::{
    body::Body,
    extract::{Path as AxumPath, Query, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use serde::Deserialize;
use std::io::SeekFrom;
use std::path::{Component, Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, OnceLock, RwLock};
use std::task::{Context, Poll};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeekExt, ReadBuf};
use tokio::process::{Child, ChildStdout, Command};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio_util::io::ReaderStream;
use tower_http::cors::CorsLayer;
use uuid::Uuid;

const ALLOWED_ORIGINS: &[&str] = &[
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
    "http://localhost:1420",
    "http://127.0.0.1:1420",
];

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Copy)]
pub struct VideoEncoder {
    pub name: &'static str,
    pub args: &'static [&'static str],
}

const CANDIDATE_ENCODERS: &[VideoEncoder] = &[
    VideoEncoder {
        name: "h264_nvenc",
        args: &[
            "-c:v",
            "h264_nvenc",
            "-preset",
            "p1",
            "-tune",
            "ll",
            "-zerolatency",
            "1",
            "-pix_fmt",
            "yuv420p",
            "-g",
            "30",
        ],
    },
    VideoEncoder {
        name: "h264_qsv",
        args: &[
            "-c:v",
            "h264_qsv",
            "-preset",
            "veryfast",
            "-pix_fmt",
            "nv12",
            "-g",
            "30",
        ],
    },
    VideoEncoder {
        name: "h264_amf",
        args: &[
            "-c:v",
            "h264_amf",
            "-quality",
            "speed",
            "-usage",
            "lowlatency",
            "-pix_fmt",
            "yuv420p",
            "-g",
            "30",
        ],
    },
    VideoEncoder {
        name: "libx264",
        args: &[
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-tune",
            "zerolatency",
            "-crf",
            "23",
            "-pix_fmt",
            "yuv420p",
            "-g",
            "30",
        ],
    },
];

fn find_ffmpeg_in_dir(dir: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.to_ascii_lowercase().starts_with("gyan.ffmpeg") {
            let p = entry.path();
            if let Ok(sub) = std::fs::read_dir(&p) {
                for s in sub.flatten() {
                    let candidate = s.path().join("bin").join("ffmpeg.exe");
                    if candidate.is_file() {
                        return Some(candidate);
                    }
                }
            }
        }
    }
    None
}

/// Resolves `ffmpeg` binary even when launched from Explorer with a stale PATH after winget install.
pub fn resolve_ffmpeg_path() -> PathBuf {
    static FFMPEG_PATH: OnceLock<PathBuf> = OnceLock::new();
    FFMPEG_PATH
        .get_or_init(|| {
            if let Ok(path_var) = std::env::var("PATH") {
                for dir in std::env::split_paths(&path_var) {
                    if !dir.is_absolute() {
                        continue;
                    }
                    let exe = dir.join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" });
                    if exe.is_file() {
                        return exe;
                    }
                }
            }
            #[cfg(windows)]
            {
                if let Some(local_data) = dirs::data_local_dir() {
                    let winget_link = local_data
                        .join("Microsoft")
                        .join("WinGet")
                        .join("Links")
                        .join("ffmpeg.exe");
                    if winget_link.is_file() {
                        return winget_link;
                    }
                    let winget_pkgs = local_data
                        .join("Microsoft")
                        .join("WinGet")
                        .join("Packages");
                    if let Some(found) = find_ffmpeg_in_dir(&winget_pkgs) {
                        return found;
                    }
                }
                for fixed in [
                    r"C:\ffmpeg\bin\ffmpeg.exe",
                    r"C:\Program Files\ffmpeg\bin\ffmpeg.exe",
                ] {
                    let p = PathBuf::from(fixed);
                    if p.is_file() {
                        return p;
                    }
                }
            }
            PathBuf::from("ffmpeg")
        })
        .clone()
}

fn probe_encoder_sync(enc: &VideoEncoder) -> bool {
    let mut cmd = std::process::Command::new(resolve_ffmpeg_path());
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x256:d=0.1",
        "-frames:v",
        "1",
    ])
    .args(enc.args)
    .args(["-f", "null", "-"])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd.status().map(|s| s.success()).unwrap_or(false)
}

/// Probes once per process for the fastest working H.264 encoder.
pub fn detect_h264_encoder() -> VideoEncoder {
    static ENCODER: OnceLock<VideoEncoder> = OnceLock::new();
    *ENCODER.get_or_init(|| {
        for enc in CANDIDATE_ENCODERS {
            if enc.name == "libx264" {
                return *enc;
            }
            if probe_encoder_sync(enc) {
                return *enc;
            }
        }
        CANDIDATE_ENCODERS[CANDIDATE_ENCODERS.len() - 1]
    })
}

fn probe_hwaccel_decode_sync(enc: VideoEncoder) -> Option<&'static [&'static str]> {
    #[cfg(not(windows))]
    {
        let _ = enc;
        return None;
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        let tmp_path = std::env::temp_dir().join(format!("ddpai_hwprobe_{}.mp4", Uuid::new_v4()));
        let ffmpeg = resolve_ffmpeg_path();

        let mut gen_cmd = std::process::Command::new(&ffmpeg);
        gen_cmd
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=256x256:d=0.2",
                "-frames:v",
                "2",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
            ])
            .arg(&tmp_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);

        let gen_ok = gen_cmd.status().map(|s| s.success()).unwrap_or(false);
        if !gen_ok {
            let _ = std::fs::remove_file(&tmp_path);
            return None;
        }

        let mut probe_cmd = std::process::Command::new(&ffmpeg);
        probe_cmd
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-hwaccel",
                "d3d11va",
                "-i",
            ])
            .arg(&tmp_path)
            .args(["-frames:v", "1", "-vf", "scale=-2:'min(ih,240)'"])
            .args(enc.args)
            .args(["-f", "null", "-"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);

        let probe_ok = probe_cmd.status().map(|s| s.success()).unwrap_or(false);
        let _ = std::fs::remove_file(&tmp_path);

        if probe_ok {
            Some(&["-hwaccel", "d3d11va"])
        } else {
            None
        }
    }
}

/// Probes once per process whether `-hwaccel d3d11va` decode works cleanly
/// with the selected H.264 encoder, falling back to `None` (CPU decode) if not.
pub fn detect_hwaccel_decode() -> Option<&'static [&'static str]> {
    static HWACCEL: OnceLock<Option<&'static [&'static str]>> = OnceLock::new();
    *HWACCEL.get_or_init(|| probe_hwaccel_decode_sync(detect_h264_encoder()))
}

struct ChildStdoutReader {
    stdout: ChildStdout,
    _child: Child,
    _permit: OwnedSemaphorePermit,
}

impl AsyncRead for ChildStdoutReader {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdout).poll_read(cx, buf)
    }
}

#[derive(Clone)]
struct MediaServerState {
    token: String,
    dcim_root: Arc<RwLock<Option<PathBuf>>>,
    encoder: VideoEncoder,
    hwaccel_args: Option<&'static [&'static str]>,
    stream_semaphore: Arc<Semaphore>,
}

#[derive(Clone)]
pub struct MediaServerHandle {
    pub base_url: String,
    pub token: String,
    dcim_root: Arc<RwLock<Option<PathBuf>>>,
    encoder: VideoEncoder,
    hwaccel_args: Option<&'static [&'static str]>,
}

impl MediaServerHandle {
    pub fn set_dcim_root(&self, root: PathBuf) {
        if let Ok(mut guard) = self.dcim_root.write() {
            *guard = Some(root);
        }
    }

    pub fn dcim_root(&self) -> Option<PathBuf> {
        self.dcim_root.read().ok().and_then(|guard| guard.clone())
    }

    pub fn encoder_name(&self) -> &'static str {
        self.encoder.name
    }

    pub fn hwaccel_args(&self) -> Option<&'static [&'static str]> {
        self.hwaccel_args
    }
}

#[derive(Deserialize)]
struct StreamQuery {
    start: Option<f64>,
    height: Option<u32>,
}

fn parse_stream_height(raw: Option<u32>) -> Option<u32> {
    match raw {
        None | Some(0) => None,
        Some(v) => Some(v.clamp(240, 2160)),
    }
}

fn content_type_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("mp4") => "video/mp4",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        _ => "application/octet-stream",
    }
}

fn parse_range_header(range_val: &str, file_size: u64) -> Option<(u64, u64)> {
    if file_size == 0 {
        return None;
    }
    let s = range_val.strip_prefix("bytes=")?;
    let (start_s, end_s) = s.split_once('-')?;
    if start_s.is_empty() {
        let suffix: u64 = end_s.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = file_size.saturating_sub(suffix);
        return Some((start, file_size - 1));
    }
    let start: u64 = start_s.parse().ok()?;
    let end: u64 = if end_s.is_empty() {
        file_size - 1
    } else {
        end_s.parse().ok()?
    };
    if start >= file_size || end < start {
        return None;
    }
    Some((start, end.min(file_size - 1)))
}

fn normalize_rel_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim_start_matches('/').trim_start_matches('\\');
    if trimmed.is_empty() || trimmed.contains('\0') {
        return None;
    }
    let mut out = PathBuf::new();
    for seg in trimmed.split(['/', '\\']) {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains(':') {
            return None;
        }
        let p = Path::new(seg);
        match p.components().next() {
            Some(Component::Normal(_)) => out.push(seg),
            _ => return None,
        }
    }
    if out.as_os_str().is_empty() {
        None
    } else {
        Some(out)
    }
}

const MEDIA_ALLOWED_EXTS: &[&str] = &["mp4", "jpg", "jpeg", "png", "webp"];
const STREAM_ALLOWED_EXTS: &[&str] = &["mp4"];

fn resolve_safe_path(
    state: &MediaServerState,
    token: &str,
    raw_rel: &str,
    allowed_exts: &[&str],
) -> Result<PathBuf, Response> {
    if token != state.token {
        return Err((StatusCode::FORBIDDEN, "Invalid token").into_response());
    }

    let Some(rel_path) = normalize_rel_path(raw_rel) else {
        return Err((StatusCode::FORBIDDEN, "Invalid path").into_response());
    };

    let ext_ok = rel_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            let lower = e.to_ascii_lowercase();
            allowed_exts.iter().any(|allowed| *allowed == lower)
        })
        .unwrap_or(false);
    if !ext_ok {
        return Err((StatusCode::FORBIDDEN, "Disallowed file type").into_response());
    }

    let root_opt = state.dcim_root.read().ok().and_then(|g| g.clone());
    let Some(root) = root_opt else {
        return Err((StatusCode::NOT_FOUND, "No DCIM root configured").into_response());
    };

    let Ok(canonical_root) = std::fs::canonicalize(&root) else {
        return Err((StatusCode::SERVICE_UNAVAILABLE, "DCIM root unavailable").into_response());
    };

    let candidate = canonical_root.join(&rel_path);
    if !candidate.exists() {
        return Err((StatusCode::NOT_FOUND, "File not found").into_response());
    }

    let Ok(canonical_candidate) = std::fs::canonicalize(&candidate) else {
        return Err((StatusCode::NOT_FOUND, "File not accessible").into_response());
    };

    if !canonical_candidate.starts_with(&canonical_root) {
        return Err((StatusCode::FORBIDDEN, "Path traversal denied").into_response());
    }

    if !canonical_candidate.is_file() {
        return Err((StatusCode::NOT_FOUND, "Not a file").into_response());
    }

    Ok(canonical_candidate)
}

async fn serve_media(
    State(state): State<MediaServerState>,
    AxumPath((token, rel_path)): AxumPath<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let state_for_check = state.clone();
    let path = match tokio::task::spawn_blocking(move || {
        resolve_safe_path(&state_for_check, &token, &rel_path, MEDIA_ALLOWED_EXTS)
    })
    .await
    {
        Ok(Ok(p)) => p,
        Ok(Err(resp)) => return resp,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, "path check failed").into_response(),
    };

    let Ok(mut file) = tokio::fs::File::open(&path).await else {
        return (StatusCode::NOT_FOUND, "Unable to open file").into_response();
    };
    let Ok(meta) = file.metadata().await else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "stat failed").into_response();
    };
    let file_size = meta.len();
    let content_type = content_type_for_path(&path);

    if let Some(range_hdr) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        let Some((start, end)) = parse_range_header(range_hdr, file_size) else {
            return (
                StatusCode::RANGE_NOT_SATISFIABLE,
                [
                    (header::CONTENT_RANGE, format!("bytes */{file_size}")),
                    (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
                ],
                "Range not satisfiable",
            )
                .into_response();
        };
        let Some(len) = end.checked_sub(start).and_then(|d| d.checked_add(1)) else {
            return (
                StatusCode::RANGE_NOT_SATISFIABLE,
                [
                    (header::CONTENT_RANGE, format!("bytes */{file_size}")),
                    (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
                ],
                "Range not satisfiable",
            )
                .into_response();
        };
        if file.seek(SeekFrom::Start(start)).await.is_err() {
            return (StatusCode::INTERNAL_SERVER_ERROR, "seek failed").into_response();
        }
        let body = Body::from_stream(ReaderStream::with_capacity(file.take(len), 64 * 1024));
        return (
            StatusCode::PARTIAL_CONTENT,
            [
                (header::CONTENT_TYPE, content_type.to_string()),
                (header::ACCEPT_RANGES, "bytes".to_string()),
                (
                    header::CONTENT_RANGE,
                    format!("bytes {start}-{end}/{file_size}"),
                ),
                (header::CONTENT_LENGTH, len.to_string()),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
            ],
            body,
        )
            .into_response();
    }

    let body = Body::from_stream(ReaderStream::with_capacity(file, 64 * 1024));
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type.to_string()),
            (header::ACCEPT_RANGES, "bytes".to_string()),
            (header::CONTENT_LENGTH, file_size.to_string()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        ],
        body,
    )
        .into_response()
}

fn build_seek_args(start_sec: f64) -> (Option<String>, Option<String>) {
    if !start_sec.is_finite() || start_sec <= 0.0 {
        return (None, None);
    }
    if start_sec > 2.0 {
        (Some(format!("{:.3}", start_sec - 2.0)), Some("2.000".to_string()))
    } else {
        (None, Some(format!("{:.3}", start_sec)))
    }
}

async fn serve_stream(
    State(state): State<MediaServerState>,
    AxumPath((token, rel_path)): AxumPath<(String, String)>,
    Query(query): Query<StreamQuery>,
) -> Response {
    let state_for_check = state.clone();
    let path = match tokio::task::spawn_blocking(move || {
        resolve_safe_path(&state_for_check, &token, &rel_path, STREAM_ALLOWED_EXTS)
    })
    .await
    {
        Ok(Ok(p)) => p,
        Ok(Err(resp)) => return resp,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, "path check failed").into_response(),
    };

    let Ok(permit) = state.stream_semaphore.clone().acquire_owned().await else {
        return (StatusCode::SERVICE_UNAVAILABLE, "Stream limiter closed").into_response();
    };

    let start_sec = query
        .start
        .filter(|v| v.is_finite() && *v >= 0.0)
        .unwrap_or(0.0);
    let (pre_ss, post_ss) = build_seek_args(start_sec);

    let mut cmd = Command::new(resolve_ffmpeg_path());
    cmd.kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-probesize",
            "65536",
            "-analyzeduration",
            "200000",
            "-fflags",
            "nobuffer",
            "-flags",
            "low_delay",
        ]);

    if let Some(hw_args) = state.hwaccel_args {
        cmd.args(hw_args);
    }

    if let Some(ref ss) = pre_ss {
        cmd.args(["-ss", ss.as_str()]);
    }

    cmd.args(["-protocol_whitelist", "file"]).arg("-i").arg(&path);

    if let Some(ref ss) = post_ss {
        cmd.args(["-ss", ss.as_str()]);
    }

    cmd.args(["-map", "0:v:0", "-map", "0:a:0?"]);

    if let Some(h) = parse_stream_height(query.height) {
        cmd.args(["-vf", &format!("scale=-2:'min(ih,{h})'")]);
    }

    cmd.args(state.encoder.args).args([
        "-c:a",
        "copy",
        "-flush_packets",
        "1",
        "-movflags",
        "frag_keyframe+empty_moov+default_base_moof",
        "-frag_duration",
        "250000",
    ]);

    if start_sec > 0.0 {
        cmd.args(["-avoid_negative_ts", "make_zero"]);
    }

    cmd.args(["-f", "mp4", "pipe:1"]);

    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to spawn ffmpeg: {e}"),
            )
                .into_response();
        }
    };

    let Some(stdout) = child.stdout.take() else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Failed to capture ffmpeg stdout",
        )
            .into_response();
    };

    let reader = ChildStdoutReader {
        stdout,
        _child: child,
        _permit: permit,
    };
    let body = Body::from_stream(ReaderStream::with_capacity(reader, 64 * 1024));

    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "video/mp4".to_string()),
            (header::CACHE_CONTROL, "no-store".to_string()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        ],
        body,
    )
        .into_response()
}

/// Starts the loopback-only HTTP media server on `127.0.0.1:0`.
pub async fn start_media_server(initial_root: Option<PathBuf>) -> Result<MediaServerHandle, String> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("failed to bind loopback media server: {e}"))?;
    let addr = listener
        .local_addr()
        .map_err(|e| format!("failed to get media server local_addr: {e}"))?;

    let token = Uuid::new_v4().to_string();
    let dcim_root = Arc::new(RwLock::new(initial_root));
    let (encoder, hwaccel_args) = tokio::task::spawn_blocking(|| {
        let enc = detect_h264_encoder();
        let hw = detect_hwaccel_decode();
        (enc, hw)
    })
    .await
    .unwrap_or((CANDIDATE_ENCODERS[CANDIDATE_ENCODERS.len() - 1], None));

    let state = MediaServerState {
        token: token.clone(),
        dcim_root: dcim_root.clone(),
        encoder,
        hwaccel_args,
        stream_semaphore: Arc::new(Semaphore::new(4)),
    };

    let allowed_origins: Vec<HeaderValue> = ALLOWED_ORIGINS
        .iter()
        .filter_map(|o| HeaderValue::from_str(o).ok())
        .collect();
    let cors = CorsLayer::new()
        .allow_origin(allowed_origins)
        .allow_methods([Method::GET, Method::HEAD, Method::OPTIONS])
        .allow_headers([header::RANGE, header::CONTENT_TYPE])
        .expose_headers([
            header::CONTENT_RANGE,
            header::ACCEPT_RANGES,
            header::CONTENT_LENGTH,
        ]);

    let app = Router::new()
        .route("/:token/media/*rel_path", get(serve_media))
        .route("/:token/stream/*rel_path", get(serve_stream))
        .layer(cors)
        .with_state(state);

    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    Ok(MediaServerHandle {
        base_url: format!("http://127.0.0.1:{}", addr.port()),
        token,
        dcim_root,
        encoder,
        hwaccel_args,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dcim_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ddpai_media_test_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn test_media_server_serves_206_byte_range() {
        let root = temp_dcim_dir();
        let data: Vec<u8> = (0..1024).map(|i| (i % 251) as u8).collect();
        std::fs::write(root.join("sample.mp4"), &data).unwrap();

        let handle = start_media_server(Some(root.clone())).await.unwrap();
        let client = reqwest::Client::new();
        let url = format!("{}/{}/media/sample.mp4", handle.base_url, handle.token);

        let resp = client
            .get(&url)
            .header("Range", "bytes=100-199")
            .send()
            .await
            .unwrap();

        assert_eq!(resp.status().as_u16(), 206);
        assert_eq!(
            resp.headers()
                .get("content-range")
                .and_then(|v| v.to_str().ok()),
            Some("bytes 100-199/1024")
        );
        assert_eq!(
            resp.headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok()),
            Some("video/mp4")
        );

        let body = resp.bytes().await.unwrap();
        assert_eq!(body.len(), 100);
        assert_eq!(&body[..], &data[100..200]);

        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn test_media_server_rejects_traversal_and_bad_token_and_missing_file() {
        let root = temp_dcim_dir();
        std::fs::write(root.join("exists.jpg"), b"jpeg-bytes").unwrap();

        let handle = start_media_server(Some(root.clone())).await.unwrap();
        let client = reqwest::Client::new();

        // Bad token -> 403
        let bad_token_url = format!("{}/wrong-token/media/exists.jpg", handle.base_url);
        assert_eq!(client.get(&bad_token_url).send().await.unwrap().status().as_u16(), 403);

        // Path traversal (both /media and /stream) -> 403
        let trav_media = format!(
            "{}/{}/media/..%2F..%2FWindows%2Fwin.ini",
            handle.base_url, handle.token
        );
        assert_eq!(client.get(&trav_media).send().await.unwrap().status().as_u16(), 403);

        let trav_stream = format!(
            "{}/{}/stream/..%2F..%2FWindows%2Fwin.ini?start=0",
            handle.base_url, handle.token
        );
        assert_eq!(client.get(&trav_stream).send().await.unwrap().status().as_u16(), 403);

        // Missing file -> 404
        let missing_url = format!(
            "{}/{}/media/does_not_exist.mp4",
            handle.base_url, handle.token
        );
        assert_eq!(client.get(&missing_url).send().await.unwrap().status().as_u16(), 404);

        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn test_parse_stream_height_clamps_bounds() {
        assert_eq!(parse_stream_height(None), None);
        assert_eq!(parse_stream_height(Some(0)), None);
        assert_eq!(parse_stream_height(Some(100)), Some(240));
        assert_eq!(parse_stream_height(Some(360)), Some(360));
        assert_eq!(parse_stream_height(Some(9999)), Some(2160));
    }

    #[tokio::test]
    #[ignore]
    async fn test_media_server_streams_h264_fmp4_from_real_clip() {
        let dcim_root = PathBuf::from(r"D:\DCIM");
        let front_dir = dcim_root.join(r"200video\front");
        let mut clips: Vec<_> = std::fs::read_dir(&front_dir)
            .expect("read D:\\DCIM\\200video\\front")
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.path()
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|s| s.eq_ignore_ascii_case("mp4"))
                    .unwrap_or(false)
            })
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        clips.sort();
        let first_clip = clips.first().expect("at least one real clip").clone();

        let handle = start_media_server(Some(dcim_root)).await.unwrap();
        println!(
            "Selected H.264 encoder: {}, hwaccel_decode: {:?}",
            handle.encoder_name(),
            handle.hwaccel_args()
        );
        println!("Streaming real clip: {first_clip}");

        let client = reqwest::Client::new();
        for query in ["?start=5", "?start=5&height=360"] {
            let url = format!(
                "{}/{}/stream/200video/front/{first_clip}{query}",
                handle.base_url, handle.token
            );

            let mut resp = client.get(&url).send().await.unwrap();
            assert_eq!(resp.status().as_u16(), 200);
            assert_eq!(
                resp.headers()
                    .get("content-type")
                    .and_then(|v| v.to_str().ok()),
                Some("video/mp4")
            );

            let mut buf = Vec::new();
            let mut found_ftyp = false;
            let mut found_moov = false;
            let mut found_moof = false;

            while let Ok(Some(chunk)) = resp.chunk().await {
                buf.extend_from_slice(&chunk);
                if !found_ftyp && buf.windows(4).any(|w| w == b"ftyp") {
                    found_ftyp = true;
                }
                if !found_moov && buf.windows(4).any(|w| w == b"moov") {
                    found_moov = true;
                }
                if !found_moof && buf.windows(4).any(|w| w == b"moof") {
                    found_moof = true;
                }
                if found_ftyp && found_moov && found_moof {
                    break;
                }
                assert!(
                    buf.len() < 16 * 1024 * 1024,
                    "did not observe ftyp+moov+moof within 16MB for {query}"
                );
            }

            // Dropping resp disconnects and triggers FFmpeg kill_on_drop(true).
            drop(resp);

            println!(
                "Query {query}: observed ftyp={found_ftyp} moov={found_moov} moof={found_moof} after {} bytes",
                buf.len()
            );
            assert!(found_ftyp, "missing ftyp box for {query}");
            assert!(found_moov, "missing moov box for {query}");
            assert!(found_moof, "missing moof box for {query}");
        }
    }

    #[test]
    fn test_build_seek_args_two_stage() {
        assert_eq!(build_seek_args(0.0), (None, None));
        assert_eq!(build_seek_args(-3.0), (None, None));
        assert_eq!(build_seek_args(f64::NAN), (None, None));
        assert_eq!(build_seek_args(1.5), (None, Some("1.500".to_string())));
        assert_eq!(
            build_seek_args(28.5),
            (Some("26.500".to_string()), Some("2.000".to_string()))
        );
    }

    #[tokio::test]
    async fn test_media_server_cors_allows_only_tauri_origins() {
        let root = temp_dcim_dir();
        std::fs::write(root.join("ok.jpg"), b"img").unwrap();
        let handle = start_media_server(Some(root.clone())).await.unwrap();
        let client = reqwest::Client::new();
        let url = format!("{}/{}/media/ok.jpg", handle.base_url, handle.token);

        let allowed = client
            .get(&url)
            .header("Origin", "http://tauri.localhost")
            .send()
            .await
            .unwrap();
        assert_eq!(
            allowed
                .headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("http://tauri.localhost")
        );

        let blocked = client
            .get(&url)
            .header("Origin", "https://evil.example")
            .send()
            .await
            .unwrap();
        assert!(blocked.headers().get("access-control-allow-origin").is_none());

        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn test_parse_range_header_rejects_suffix_zero_and_empty_file() {
        assert_eq!(parse_range_header("bytes=-0", 1024), None);
        assert_eq!(parse_range_header("bytes=-10", 0), None);
        assert_eq!(parse_range_header("bytes=0-10", 0), None);
        assert_eq!(parse_range_header("bytes=-10", 100), Some((90, 99)));
    }

    #[tokio::test]
    async fn test_media_server_enforces_ext_allowlist_ads_and_nosniff() {
        let root = temp_dcim_dir();
        std::fs::write(root.join("secret.txt"), b"nope").unwrap();
        std::fs::write(root.join("ok.jpg"), b"img").unwrap();
        let handle = start_media_server(Some(root.clone())).await.unwrap();
        let client = reqwest::Client::new();

        let txt_url = format!("{}/{}/media/secret.txt", handle.base_url, handle.token);
        assert_eq!(client.get(&txt_url).send().await.unwrap().status().as_u16(), 403);

        let ads_url = format!("{}/{}/media/ok.jpg:ads", handle.base_url, handle.token);
        assert_eq!(client.get(&ads_url).send().await.unwrap().status().as_u16(), 403);

        let ok_url = format!("{}/{}/media/ok.jpg", handle.base_url, handle.token);
        let resp = client.get(&ok_url).send().await.unwrap();
        assert_eq!(resp.status().as_u16(), 200);
        assert_eq!(
            resp.headers()
                .get("x-content-type-options")
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );

        let _ = std::fs::remove_dir_all(root);
    }
}
