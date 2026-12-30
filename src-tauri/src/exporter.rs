use crate::media_server::resolve_ffmpeg_path;
use crate::models::{
    ClipEntry, ExportClipRequest, ExportClipResult, ExportGpxResult, TripDetail,
};
use std::fmt::Write as _;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const MAX_EXPORT_DURATION_SEC: f64 = 300.0;

#[derive(Debug, Clone, PartialEq)]
pub struct ClipSlice {
    pub front_path: PathBuf,
    pub rear_path: Option<PathBuf>,
    pub offset_in_clip_sec: f64,
    pub duration_sec: f64,
}

fn join_safe_rel_path(dcim_root: &Path, raw_rel: &str) -> Result<PathBuf, String> {
    let trimmed = raw_rel.trim_start_matches('/').trim_start_matches('\\');
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(format!("Invalid clip path: {raw_rel}"));
    }
    let mut out = dcim_root.to_path_buf();
    for seg in trimmed.split(['/', '\\']) {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains(':') {
            return Err(format!("Unsafe clip path traversal: {raw_rel}"));
        }
        match Path::new(seg).components().next() {
            Some(Component::Normal(_)) => out.push(seg),
            _ => return Err(format!("Invalid clip path segment: {raw_rel}")),
        }
    }
    Ok(out)
}

pub fn compute_clip_slices(
    dcim_root: &Path,
    clips: &[ClipEntry],
    start_sec: f64,
    end_sec: f64,
) -> Result<Vec<ClipSlice>, String> {
    if !start_sec.is_finite() || !end_sec.is_finite() {
        return Err("Export range must be finite numbers.".to_string());
    }
    if start_sec < 0.0 {
        return Err("Export start time cannot be negative.".to_string());
    }
    if end_sec <= start_sec {
        return Err("Export end time must be after start time.".to_string());
    }
    let span = end_sec - start_sec;
    if span > MAX_EXPORT_DURATION_SEC + 1e-6 {
        return Err(format!(
            "Export range ({span:.1}s) exceeds maximum {MAX_EXPORT_DURATION_SEC:.0}s."
        ));
    }

    let mut slices = Vec::new();
    for clip in clips {
        if !clip.trip_offset_sec.is_finite() || !clip.duration_sec.is_finite() {
            return Err("Clip timing metadata must be finite numbers.".to_string());
        }
        let clip_start = clip.trip_offset_sec;
        let clip_end = clip.trip_offset_sec + clip.duration_sec.max(0.0);
        let overlap_start = start_sec.max(clip_start);
        let overlap_end = end_sec.min(clip_end);
        let dur = overlap_end - overlap_start;
        if dur <= 0.05 {
            continue;
        }
        let front_path = join_safe_rel_path(dcim_root, &clip.front_rel_path)?;
        let rear_path = match clip.rear_rel_path.as_deref() {
            Some(rel) => Some(join_safe_rel_path(dcim_root, rel)?),
            None => None,
        };
        slices.push(ClipSlice {
            front_path,
            rear_path,
            offset_in_clip_sec: (overlap_start - clip_start).max(0.0),
            duration_sec: dur,
        });
    }

    if slices.is_empty() {
        return Err("No dashcam clips overlap the selected export range.".to_string());
    }
    Ok(slices)
}

fn validate_output_path(output_path: &str, required_ext: &str) -> Result<PathBuf, String> {
    let trimmed = output_path.trim();
    if trimmed.is_empty() {
        return Err("Output path cannot be empty.".to_string());
    }
    let path = PathBuf::from(trimmed);
    let ext_ok = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case(required_ext))
        .unwrap_or(false);
    if !ext_ok {
        return Err(format!("Output file must have .{required_ext} extension."));
    }
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "Output path must include a parent directory.".to_string())?;
    if !parent.is_dir() {
        return Err(format!(
            "Output directory does not exist: {}",
            parent.display()
        ));
    }
    Ok(path)
}

fn xml_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn build_trip_gpx(trip: &TripDetail) -> Result<(String, usize), String> {
    let valid_pts: Vec<_> = trip
        .gps_samples
        .iter()
        .filter(|s| {
            s.valid
                && s.lat.is_finite()
                && s.lon.is_finite()
                && !(s.lat == 0.0 && s.lon == 0.0)
        })
        .collect();

    if valid_pts.is_empty() {
        return Err("This trip has no valid GPS points to export.".to_string());
    }

    let name = format!("Trip {}", trip.summary.index + 1);
    let mut xml = String::with_capacity(valid_pts.len() * 64 + 256);
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    xml.push_str("<gpx version=\"1.1\" creator=\"DriveWay\" xmlns=\"http://www.topografix.com/GPX/1/1\">\n");
    let _ = writeln!(xml, "  <trk>\n    <name>{}</name>\n    <trkseg>", xml_escape(&name));
    for pt in &valid_pts {
        let _ = writeln!(xml, "      <trkpt lat=\"{:.6}\" lon=\"{:.6}\"/>", pt.lat, pt.lon);
    }
    xml.push_str("    </trkseg>\n  </trk>\n</gpx>\n");

    Ok((xml, valid_pts.len()))
}

fn run_ffmpeg(args: &[String]) -> Result<(), String> {
    use std::io::Read;
    use std::time::{Duration, Instant};

    const FFMPEG_TIMEOUT: Duration = Duration::from_secs(300);
    const MAX_STDERR_BYTES: u64 = 64 * 1024;

    let ffmpeg = resolve_ffmpeg_path();
    let mut cmd = Command::new(&ffmpeg);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start FFmpeg ({}): {e}", ffmpeg.display()))?;

    let stderr_handle = child.stderr.take().map(|err| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = err.take(MAX_STDERR_BYTES).read_to_end(&mut buf);
            buf
        })
    });

    let deadline = Instant::now() + FFMPEG_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("FFmpeg export timed out.".to_string());
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Failed waiting for FFmpeg: {e}"));
            }
        }
    };

    let stderr_bytes = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    if !status.success() {
        let stderr = String::from_utf8_lossy(&stderr_bytes);
        let msg = stderr.trim();
        return Err(if msg.is_empty() {
            format!("FFmpeg exited with status {status}")
        } else {
            format!("FFmpeg export failed: {msg}")
        });
    }
    Ok(())
}

fn build_concat_args(
    slices: &[ClipSlice],
    use_rear: bool,
    include_audio: bool,
    output_path: &Path,
) -> Vec<String> {
    let mut args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-y".to_string(),
    ];

    for slice in slices {
        let src = if use_rear {
            slice.rear_path.as_ref().expect("rear_path validated")
        } else {
            &slice.front_path
        };
        args.push("-ss".to_string());
        args.push(format!("{:.3}", slice.offset_in_clip_sec));
        args.push("-t".to_string());
        args.push(format!("{:.3}", slice.duration_sec));
        args.push("-protocol_whitelist".to_string());
        args.push("file".to_string());
        args.push("-i".to_string());
        args.push(src.to_string_lossy().to_string());
    }

    if slices.len() == 1 {
        args.extend([
            "-c:v".to_string(),
            "libx264".to_string(),
            "-preset".to_string(),
            "veryfast".to_string(),
            "-crf".to_string(),
            "21".to_string(),
            "-pix_fmt".to_string(),
            "yuv420p".to_string(),
        ]);
        if include_audio {
            args.extend(["-c:a".to_string(), "aac".to_string(), "-b:a".to_string(), "128k".to_string()]);
        } else {
            args.push("-an".to_string());
        }
    } else {
        let mut fc = String::new();
        for i in 0..slices.len() {
            if include_audio {
                let _ = write!(fc, "[{i}:v][{i}:a]");
            } else {
                let _ = write!(fc, "[{i}:v]");
            }
        }
        if include_audio {
            let _ = write!(fc, "concat=n={}:v=1:a=1[v][a]", slices.len());
            args.extend([
                "-filter_complex".to_string(),
                fc,
                "-map".to_string(),
                "[v]".to_string(),
                "-map".to_string(),
                "[a]".to_string(),
            ]);
        } else {
            let _ = write!(fc, "concat=n={}:v=1:a=0[v]", slices.len());
            args.extend([
                "-filter_complex".to_string(),
                fc,
                "-map".to_string(),
                "[v]".to_string(),
            ]);
        }
        args.extend([
            "-c:v".to_string(),
            "libx264".to_string(),
            "-preset".to_string(),
            "veryfast".to_string(),
            "-crf".to_string(),
            "21".to_string(),
            "-pix_fmt".to_string(),
            "yuv420p".to_string(),
        ]);
        if include_audio {
            args.extend(["-c:a".to_string(), "aac".to_string(), "-b:a".to_string(), "128k".to_string()]);
        }
    }

    args.extend([
        "-movflags".to_string(),
        "+faststart".to_string(),
        output_path.to_string_lossy().to_string(),
    ]);
    args
}

fn build_pip_args(slices: &[ClipSlice], include_audio: bool, output_path: &Path) -> Vec<String> {
    let mut args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-y".to_string(),
    ];

    for slice in slices {
        args.push("-ss".to_string());
        args.push(format!("{:.3}", slice.offset_in_clip_sec));
        args.push("-t".to_string());
        args.push(format!("{:.3}", slice.duration_sec));
        args.push("-protocol_whitelist".to_string());
        args.push("file".to_string());
        args.push("-i".to_string());
        args.push(slice.front_path.to_string_lossy().to_string());
    }
    for slice in slices {
        let rear = slice.rear_path.as_ref().expect("rear_path validated");
        args.push("-ss".to_string());
        args.push(format!("{:.3}", slice.offset_in_clip_sec));
        args.push("-t".to_string());
        args.push(format!("{:.3}", slice.duration_sec));
        args.push("-protocol_whitelist".to_string());
        args.push("file".to_string());
        args.push("-i".to_string());
        args.push(rear.to_string_lossy().to_string());
    }

    let n = slices.len();
    let mut fc = String::new();
    if n == 1 {
        fc.push_str("[1:v]scale=480:-2[pip];[0:v][pip]overlay=W-w-24:24[vout]");
        args.extend([
            "-filter_complex".to_string(),
            fc,
            "-map".to_string(),
            "[vout]".to_string(),
        ]);
        if include_audio {
            args.extend(["-map".to_string(), "0:a?".to_string()]);
        }
    } else {
        for i in 0..n {
            if include_audio {
                let _ = write!(fc, "[{i}:v][{i}:a]");
            } else {
                let _ = write!(fc, "[{i}:v]");
            }
        }
        if include_audio {
            let _ = write!(fc, "concat=n={n}:v=1:a=1[vf][a];");
        } else {
            let _ = write!(fc, "concat=n={n}:v=1:a=0[vf];");
        }
        for i in 0..n {
            let _ = write!(fc, "[{}:v]", n + i);
        }
        let _ = write!(fc, "concat=n={n}:v=1:a=0[vr];[vr]scale=480:-2[pip];[vf][pip]overlay=W-w-24:24[vout]");
        args.extend([
            "-filter_complex".to_string(),
            fc,
            "-map".to_string(),
            "[vout]".to_string(),
        ]);
        if include_audio {
            args.extend(["-map".to_string(), "[a]".to_string()]);
        }
    }

    args.extend([
        "-c:v".to_string(),
        "libx264".to_string(),
        "-preset".to_string(),
        "veryfast".to_string(),
        "-crf".to_string(),
        "21".to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
    ]);
    if include_audio {
        args.extend(["-c:a".to_string(), "aac".to_string(), "-b:a".to_string(), "128k".to_string()]);
    }
    args.extend([
        "-movflags".to_string(),
        "+faststart".to_string(),
        output_path.to_string_lossy().to_string(),
    ]);
    args
}

fn is_missing_audio_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("matches no streams")
        || lower.contains("stream specifier")
        || lower.contains("does not contain any stream")
}

pub fn export_clip_range_blocking(
    dcim_root: &Path,
    trip: &TripDetail,
    req: &ExportClipRequest,
) -> Result<ExportClipResult, String> {
    let channel = req.channel.trim().to_ascii_lowercase();
    if !matches!(channel.as_str(), "front" | "rear" | "pip") {
        return Err(format!("Unsupported export channel: {}", req.channel));
    }
    let output_path = validate_output_path(&req.output_path, "mp4")?;
    let canon_root = std::fs::canonicalize(dcim_root)
        .map_err(|e| format!("DCIM root unavailable: {e}"))?;
    let slices = compute_clip_slices(&canon_root, &trip.clips, req.start_sec, req.end_sec)?;

    for slice in &slices {
        if channel == "front" || channel == "pip" {
            if !slice.front_path.is_file() {
                return Err(format!(
                    "Front clip file not found: {}",
                    slice.front_path.display()
                ));
            }
            let canon_front = std::fs::canonicalize(&slice.front_path)
                .map_err(|e| format!("Front clip unreadable: {e}"))?;
            if !canon_front.starts_with(&canon_root) {
                return Err("Front clip escapes DCIM root.".to_string());
            }
        }
        if channel == "rear" || channel == "pip" {
            let rear = slice
                .rear_path
                .as_ref()
                .ok_or_else(|| "Selected range has no rear camera clip.".to_string())?;
            if !rear.is_file() {
                return Err(format!("Rear clip file not found: {}", rear.display()));
            }
            let canon_rear = std::fs::canonicalize(rear)
                .map_err(|e| format!("Rear clip unreadable: {e}"))?;
            if !canon_rear.starts_with(&canon_root) {
                return Err("Rear clip escapes DCIM root.".to_string());
            }
        }
    }

    match channel.as_str() {
        "rear" => {
            let args = build_concat_args(&slices, true, false, &output_path);
            run_ffmpeg(&args)?;
        }
        "front" => {
            let args = build_concat_args(&slices, false, true, &output_path);
            if let Err(err) = run_ffmpeg(&args) {
                if is_missing_audio_error(&err) {
                    let fallback = build_concat_args(&slices, false, false, &output_path);
                    run_ffmpeg(&fallback)?;
                } else {
                    return Err(err);
                }
            }
        }
        "pip" => {
            let args = build_pip_args(&slices, true, &output_path);
            if let Err(err) = run_ffmpeg(&args) {
                if is_missing_audio_error(&err) {
                    let fallback = build_pip_args(&slices, false, &output_path);
                    run_ffmpeg(&fallback)?;
                } else {
                    return Err(err);
                }
            }
        }
        _ => unreachable!(),
    }

    let bytes_written = std::fs::metadata(&output_path)
        .map_err(|e| format!("Export finished but output file is unreadable: {e}"))?
        .len();

    Ok(ExportClipResult {
        output_path: output_path.to_string_lossy().to_string(),
        duration_sec: slices.iter().map(|s| s.duration_sec).sum(),
        bytes_written,
    })
}

pub fn export_trip_gpx_blocking(
    trip: &TripDetail,
    output_path: &str,
) -> Result<ExportGpxResult, String> {
    let target = validate_output_path(output_path, "gpx")?;
    let (xml, point_count) = build_trip_gpx(trip)?;
    std::fs::write(&target, xml)
        .map_err(|e| format!("Failed to write GPX file {}: {e}", target.display()))?;
    Ok(ExportGpxResult {
        output_path: target.to_string_lossy().to_string(),
        point_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{GpsSample, TripSummary};

    fn make_clip(id: &str, offset: f64, dur: f64, rear: Option<&str>) -> ClipEntry {
        ClipEntry {
            id: id.to_string(),
            front_rel_path: format!("200video/front/{id}.mp4"),
            rear_rel_path: rear.map(|r| format!("200video/rear/{r}.mp4")),
            start_local_iso: "2026-12-28T20:00:00".to_string(),
            trip_offset_sec: offset,
            duration_sec: dur,
            has_gps: true,
        }
    }

    fn make_trip(gps_samples: Vec<GpsSample>) -> TripDetail {
        TripDetail {
            summary: TripSummary {
                id: "trip-1".to_string(),
                index: 10,
                start_local_iso: "2026-12-28T20:00:00".to_string(),
                end_local_iso: "2026-12-28T20:02:00".to_string(),
                duration_sec: 120.0,
                distance_km: 1.5,
                max_speed_kmh: 65.0,
                clip_count: 2,
                has_gps: true,
                overview_path: vec![],
                photo_pin_count: 0,
                bump_event_count: 0,
            },
            clips: vec![
                make_clip("c1", 0.0, 60.0, Some("r1")),
                make_clip("c2", 60.0, 60.0, Some("r2")),
            ],
            gps_samples,
            gsensor_samples: vec![],
            median_gravity: 1000.0,
            event_pins: vec![],
        }
    }

    #[test]
    fn test_compute_clip_slices_single_and_multi_clip_boundary() {
        let root = Path::new(r"D:\DCIM");
        let clips = vec![
            make_clip("c1", 0.0, 60.0, Some("r1")),
            make_clip("c2", 60.0, 60.0, Some("r2")),
        ];

        let single = compute_clip_slices(root, &clips, 10.0, 40.0).unwrap();
        assert_eq!(single.len(), 1);
        assert!((single[0].offset_in_clip_sec - 10.0).abs() < 1e-6);
        assert!((single[0].duration_sec - 30.0).abs() < 1e-6);

        let multi = compute_clip_slices(root, &clips, 50.0, 80.0).unwrap();
        assert_eq!(multi.len(), 2);
        assert!((multi[0].offset_in_clip_sec - 50.0).abs() < 1e-6);
        assert!((multi[0].duration_sec - 10.0).abs() < 1e-6);
        assert!((multi[1].offset_in_clip_sec - 0.0).abs() < 1e-6);
        assert!((multi[1].duration_sec - 20.0).abs() < 1e-6);
    }

    #[test]
    fn test_compute_clip_slices_rejects_invalid_and_oversized_range() {
        let root = Path::new(r"D:\DCIM");
        let clips = vec![make_clip("c1", 0.0, 400.0, None)];

        assert!(compute_clip_slices(root, &clips, -1.0, 10.0).is_err());
        assert!(compute_clip_slices(root, &clips, 20.0, 10.0).is_err());
        assert!(compute_clip_slices(root, &clips, 0.0, 301.0).is_err());
        assert!(compute_clip_slices(root, &clips, f64::NAN, 10.0).is_err());
    }

    #[test]
    fn test_build_trip_gpx_filters_invalid_samples() {
        let trip = make_trip(vec![
            GpsSample {
                t_sec: 0.0,
                lat: -6.2,
                lon: 106.8,
                speed_kmh: 40.0,
                heading_deg: 0.0,
                valid: true,
            },
            GpsSample {
                t_sec: 1.0,
                lat: 0.0,
                lon: 0.0,
                speed_kmh: 0.0,
                heading_deg: 0.0,
                valid: true,
            },
            GpsSample {
                t_sec: 2.0,
                lat: -6.21,
                lon: 106.81,
                speed_kmh: 45.0,
                heading_deg: 10.0,
                valid: false,
            },
            GpsSample {
                t_sec: 3.0,
                lat: -6.22,
                lon: 106.82,
                speed_kmh: 50.0,
                heading_deg: 12.0,
                valid: true,
            },
        ]);

        let (xml, count) = build_trip_gpx(&trip).unwrap();
        assert_eq!(count, 2);
        assert!(xml.contains("creator=\"DriveWay\""));
        assert!(xml.contains("<name>Trip 11</name>"));
        assert!(xml.contains("lat=\"-6.200000\" lon=\"106.800000\""));
        assert!(xml.contains("lat=\"-6.220000\" lon=\"106.820000\""));
        assert!(!xml.contains("lat=\"0.000000\""));
    }

    #[test]
    fn test_is_missing_audio_error_matches_only_stream_errors() {
        assert!(is_missing_audio_error("Stream specifier ':a' in filtergraph matches no streams."));
        assert!(is_missing_audio_error("Output file #0 does not contain any stream"));
        assert!(!is_missing_audio_error("No space left on device"));
        assert!(!is_missing_audio_error("Invalid data found when processing input"));
    }
}
