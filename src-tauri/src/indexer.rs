use crate::gps_parser::{parse_gpx_bytes, ParsedGpx};
use crate::models::{
    CatalogIncident, ClipEntry, DriveCatalog, EventPin, GpsSample, GsensorSample, TripDetail,
    TripSummary,
};
use crate::mp4_duration::read_mp4_duration_sec;
use chrono::NaiveDateTime;
use rayon::prelude::*;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

const TRIP_GAP_THRESHOLD_SEC: f64 = 300.0;
const GPX_PREFIX_TOLERANCE_SEC: i64 = 3;
const PHOTO_DEDUP_TOLERANCE_SEC: f64 = 2.0;
const OVERVIEW_MAX_POINTS: usize = 200;
const DEFAULT_BUMP_THRESHOLD_G: f64 = 0.35;
const CATALOG_BUMP_FLOOR_G: f64 = 0.25;
const BUMP_COOLDOWN_SEC: f64 = 8.0;
const BUMP_PHOTO_DEDUP_SEC: f64 = 3.0;

/// Scans Windows drive letters `A:`–`Z:` for `<drive>:\DCIM\200video\front`.
pub fn detect_ddpai_drives() -> Vec<String> {
    let mut found = Vec::new();
    for letter in b'A'..=b'Z' {
        let drive = format!("{}:\\DCIM", letter as char);
        let probe = PathBuf::from(&drive).join("200video").join("front");
        if probe.is_dir() {
            found.push(drive);
        }
    }
    found
}

struct RawClip {
    prefix: String,
    start_dt: NaiveDateTime,
    start_epoch: i64,
    front_file: String,
    front_path: PathBuf,
    rear_rel_path: Option<String>,
    nominal_duration_sec: Option<f64>,
    duration_sec: f64,
}

struct RawGpxEntry {
    file_prefix: Option<String>,
    parsed: ParsedGpx,
}

struct RawPhoto {
    is_front: bool,
    clip_prefix: String,
    clip_dt: NaiveDateTime,
    offset_sec: f64,
    abs_epoch: f64,
    rel_path: String,
}

fn parse_prefix_dt(prefix: &str) -> Option<NaiveDateTime> {
    if prefix.len() < 14 || !prefix.bytes().take(14).all(|b| b.is_ascii_digit()) {
        return None;
    }
    NaiveDateTime::parse_from_str(&prefix[0..14], "%Y%m%d%H%M%S").ok()
}

fn extract_clip_prefix_and_nominal(file_name: &str) -> Option<(String, Option<f64>)> {
    let stem = file_name.rsplit_once('.').map(|(s, _)| s).unwrap_or(file_name);
    if stem.len() < 14 || !stem.bytes().take(14).all(|b| b.is_ascii_digit()) {
        return None;
    }
    let prefix = stem[0..14].to_string();
    let nominal = stem
        .get(15..)
        .and_then(|rest| rest.split('_').next())
        .and_then(|d| d.parse::<f64>().ok())
        .filter(|v| *v > 0.0 && *v < 3600.0);
    Some((prefix, nominal))
}

fn parse_photo_filename(file_name: &str, is_front: bool, rel_path: String) -> Option<RawPhoto> {
    let stem = file_name.rsplit_once('.').map(|(s, _)| s)?;
    let parts: Vec<&str> = stem.split('_').collect();
    if parts.len() < 3 {
        return None;
    }
    // Format: G_YYYYMMDDHHMMSS_OFFSET_DUR_L.jpg or U_YYYYMMDDHHMMSS_OFFSET_DUR_L.jpg
    let prefix = parts[1];
    let clip_dt = parse_prefix_dt(prefix)?;
    let offset_sec: f64 = parts[2].parse().ok().filter(|v: &f64| v.is_finite() && *v >= 0.0)?;
    Some(RawPhoto {
        is_front,
        clip_prefix: prefix[0..14].to_string(),
        clip_dt,
        offset_sec,
        abs_epoch: clip_dt.and_utc().timestamp() as f64 + offset_sec,
        rel_path,
    })
}

fn format_local_iso(dt: NaiveDateTime) -> String {
    dt.format("%Y-%m-%dT%H:%M:%S").to_string()
}

fn haversine_km(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let r = 6371.0_f64;
    let d_lat = (lat2 - lat1).to_radians();
    let d_lon = (lon2 - lon1).to_radians();
    let a = (d_lat / 2.0).sin().powi(2)
        + lat1.to_radians().cos() * lat2.to_radians().cos() * (d_lon / 2.0).sin().powi(2);
    let c = 2.0 * a.sqrt().atan2((1.0 - a).sqrt());
    r * c
}

fn compute_median(values: &mut [f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    values.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mid = values.len() / 2;
    if values.len() % 2 == 1 {
        values[mid]
    } else {
        (values[mid - 1] + values[mid]) / 2.0
    }
}

fn downsample_overview(valid_gps: &[&GpsSample], max_pts: usize) -> Vec<[f64; 3]> {
    if valid_gps.is_empty() || max_pts == 0 {
        return Vec::new();
    }
    if valid_gps.len() <= max_pts {
        return valid_gps
            .iter()
            .map(|s| [s.lat, s.lon, s.speed_kmh])
            .collect();
    }
    let last = valid_gps.len() - 1;
    let denom = (max_pts - 1) as f64;
    let mut out = Vec::with_capacity(max_pts);
    for i in 0..max_pts {
        let idx = ((i as f64 * last as f64) / denom).round() as usize;
        let s = valid_gps[idx.min(last)];
        out.push([s.lat, s.lon, s.speed_kmh]);
    }
    out
}

fn compute_cam_time_offset_sec(cam_time_prefix: Option<&str>, clip_start_epoch: i64) -> f64 {
    cam_time_prefix
        .and_then(parse_prefix_dt)
        .map(|dt| (dt.and_utc().timestamp() - clip_start_epoch) as f64)
        .filter(|d| d.abs() <= 5.0)
        .unwrap_or(0.0)
}

fn count_clustered_bumps(
    gsensor: &[GsensorSample],
    photo_pins: &[EventPin],
    threshold_g: f64,
    cooldown_sec: f64,
    photo_dedup_sec: f64,
) -> usize {
    let mut count = 0usize;
    let mut cluster_start_t: Option<f64> = None;

    for s in gsensor {
        if !s.norm_delta_g.is_finite() || s.norm_delta_g < threshold_g {
            continue;
        }
        if photo_pins
            .iter()
            .any(|p| (p.t_sec - s.t_sec).abs() <= photo_dedup_sec)
        {
            continue;
        }
        match cluster_start_t {
            Some(start_t) if s.t_sec - start_t <= cooldown_sec => {}
            _ => {
                cluster_start_t = Some(s.t_sec);
                count += 1;
            }
        }
    }

    count
}

fn interpolate_gps_at(valid_gps: &[&GpsSample], t_sec: f64) -> Option<(f64, f64)> {
    if valid_gps.is_empty() {
        return None;
    }
    if t_sec <= valid_gps[0].t_sec {
        return Some((valid_gps[0].lat, valid_gps[0].lon));
    }
    let last = valid_gps[valid_gps.len() - 1];
    if t_sec >= last.t_sec {
        return Some((last.lat, last.lon));
    }
    let idx = valid_gps.partition_point(|s| s.t_sec < t_sec);
    if idx == 0 {
        return Some((valid_gps[0].lat, valid_gps[0].lon));
    }
    let a = valid_gps[idx - 1];
    let b = valid_gps[idx];
    let dt = b.t_sec - a.t_sec;
    if dt <= 1e-6 {
        return Some((a.lat, a.lon));
    }
    let frac = ((t_sec - a.t_sec) / dt).clamp(0.0, 1.0);
    Some((a.lat + (b.lat - a.lat) * frac, a.lon + (b.lon - a.lon) * frac))
}

fn collect_rear_entries(rear_dir: &Path) -> (HashMap<String, String>, Vec<(i64, String)>) {
    let mut exact = HashMap::new();
    let mut by_epoch = Vec::new();
    let Ok(entries) = fs::read_dir(rear_dir) else {
        return (exact, by_epoch);
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
            continue;
        };
        if !ext.eq_ignore_ascii_case("mp4") {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if let Some((prefix, _)) = extract_clip_prefix_and_nominal(name) {
            let rel = format!("200video/rear/{name}");
            // Prefer exact *_A.mp4 suffix if a duplicate prefix ever exists.
            let is_a = name.to_ascii_lowercase().ends_with("_a.mp4");
            if is_a || !exact.contains_key(&prefix) {
                exact.insert(prefix.clone(), rel.clone());
            }
            if let Some(dt) = parse_prefix_dt(&prefix) {
                by_epoch.push((dt.and_utc().timestamp(), rel));
            }
        }
    }
    by_epoch.sort_by_key(|(epoch, _)| *epoch);
    (exact, by_epoch)
}

fn match_rear_rel_path(
    prefix: &str,
    start_epoch: i64,
    exact: &HashMap<String, String>,
    by_epoch: &[(i64, String)],
) -> Option<String> {
    if let Some(hit) = exact.get(prefix) {
        return Some(hit.clone());
    }
    // DDPAI rear clips can skew by 1-2s from the front clip timestamp.
    by_epoch
        .iter()
        .filter_map(|(ep, rel)| {
            let diff = (ep - start_epoch).abs();
            if diff <= 3 {
                Some((diff, rel))
            } else {
                None
            }
        })
        .min_by_key(|(diff, _)| *diff)
        .map(|(_, rel)| rel.clone())
}

fn load_all_gpx_entries(dcim_root: &Path) -> Vec<RawGpxEntry> {
    let gps_dir = dcim_root.join("203gps");
    let mut loose_paths = Vec::new();
    if let Ok(entries) = fs::read_dir(&gps_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file()
                && path
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|e| e.eq_ignore_ascii_case("gpx"))
                    .unwrap_or(false)
            {
                loose_paths.push(path);
            }
        }
    }

    let tar_dir = gps_dir.join("tar");
    let mut tar_paths = Vec::new();
    if let Ok(entries) = fs::read_dir(&tar_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file()
                && path
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|e| e.eq_ignore_ascii_case("git") || e.eq_ignore_ascii_case("tar"))
                    .unwrap_or(false)
            {
                tar_paths.push(path);
            }
        }
    }

    const MAX_GPX_ENTRY_BYTES: u64 = 16 * 1024 * 1024;
    let mut parsed_loose: Vec<RawGpxEntry> = loose_paths
        .par_iter()
        .filter_map(|path| {
            let meta = fs::metadata(path).ok()?;
            if meta.len() > MAX_GPX_ENTRY_BYTES {
                return None;
            }
            let bytes = fs::read(path).ok()?;
            let name = path.file_name().and_then(|s| s.to_str())?;
            let file_prefix = extract_clip_prefix_and_nominal(name).map(|(p, _)| p);
            let parsed = parse_gpx_bytes(&bytes);
            Some(RawGpxEntry {
                file_prefix,
                parsed,
            })
        })
        .collect();

    let parsed_from_tar: Vec<RawGpxEntry> = tar_paths
        .par_iter()
        .flat_map(|tar_path| {
            let mut batch = Vec::new();
            let Ok(file) = File::open(tar_path) else {
                return batch;
            };
            let mut archive = tar::Archive::new(file);
            let Ok(entries) = archive.entries() else {
                return batch;
            };
            for entry_res in entries {
                let Ok(entry) = entry_res else {
                    continue;
                };
                if !entry.header().entry_type().is_file() {
                    continue;
                }
                let entry_name = match entry.path() {
                    Ok(p) => p
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_string(),
                    Err(_) => continue,
                };
                if !entry_name.to_ascii_lowercase().ends_with(".gpx") {
                    continue;
                }
                let mut bytes = Vec::new();
                if entry.take(MAX_GPX_ENTRY_BYTES + 1).read_to_end(&mut bytes).is_err() {
                    continue;
                }
                if (bytes.len() as u64) > MAX_GPX_ENTRY_BYTES {
                    continue;
                }
                let file_prefix = extract_clip_prefix_and_nominal(&entry_name).map(|(p, _)| p);
                let parsed = parse_gpx_bytes(&bytes);
                batch.push(RawGpxEntry {
                    file_prefix,
                    parsed,
                });
            }
            batch
        })
        .collect();

    parsed_loose.extend(parsed_from_tar);
    parsed_loose
}

fn load_all_photos(dcim_root: &Path) -> Vec<RawPhoto> {
    let mut photos = Vec::new();
    for (subdir, is_front) in [("front", true), ("rear", false)] {
        let dir = dcim_root.join("201photo").join(subdir);
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let is_jpg = path
                .extension()
                .and_then(|s| s.to_str())
                .map(|e| e.eq_ignore_ascii_case("jpg") || e.eq_ignore_ascii_case("jpeg"))
                .unwrap_or(false);
            if !is_jpg {
                continue;
            }
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let rel_path = format!("201photo/{subdir}/{name}");
            if let Some(photo) = parse_photo_filename(name, is_front, rel_path) {
                photos.push(photo);
            }
        }
    }
    photos.sort_by(|a, b| {
        a.abs_epoch
            .partial_cmp(&b.abs_epoch)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.is_front.cmp(&a.is_front))
    });
    photos
}

/// Indexes a DDPAI `DCIM` directory zero-copy (reads only MP4 headers, GPX/tar telemetry, and photo names).
pub fn index_dcim(
    dcim_root: &Path,
    media_base_url: &str,
    media_token: &str,
) -> Result<(DriveCatalog, HashMap<String, TripDetail>), String> {
    let front_dir = dcim_root.join("200video").join("front");
    if !front_dir.is_dir() {
        return Err(format!(
            "DDPAI front video directory not found: {}",
            front_dir.display()
        ));
    }

    let (rear_exact, rear_by_epoch) = collect_rear_entries(&dcim_root.join("200video").join("rear"));

    let mut raw_clips = Vec::new();
    let entries = fs::read_dir(&front_dir)
        .map_err(|e| format!("Failed to read {}: {e}", front_dir.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let is_mp4 = path
            .extension()
            .and_then(|s| s.to_str())
            .map(|e| e.eq_ignore_ascii_case("mp4"))
            .unwrap_or(false);
        if !is_mp4 {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some((prefix, nominal_duration_sec)) = extract_clip_prefix_and_nominal(name) else {
            continue;
        };
        let Some(start_dt) = parse_prefix_dt(&prefix) else {
            continue;
        };
        let start_epoch = start_dt.and_utc().timestamp();
        let rear_rel_path = match_rear_rel_path(&prefix, start_epoch, &rear_exact, &rear_by_epoch);
        raw_clips.push(RawClip {
            prefix,
            start_dt,
            start_epoch,
            front_file: name.to_string(),
            front_path: path,
            rear_rel_path,
            nominal_duration_sec,
            duration_sec: 60.0,
        });
    }

    // Parallel MP4 moov/mvhd duration scan with nominal _DDDD fallback.
    raw_clips.par_iter_mut().for_each(|clip| {
        clip.duration_sec = read_mp4_duration_sec(&clip.front_path)
            .or(clip.nominal_duration_sec)
            .unwrap_or(60.0);
    });

    raw_clips.sort_by(|a, b| {
        a.start_epoch
            .cmp(&b.start_epoch)
            .then_with(|| a.front_file.cmp(&b.front_file))
    });

    let total_clips = raw_clips.len();

    // Build exact prefix lookup for clips.
    let mut prefix_to_clip: HashMap<String, usize> = HashMap::with_capacity(total_clips);
    for (idx, clip) in raw_clips.iter().enumerate() {
        prefix_to_clip.entry(clip.prefix.clone()).or_insert(idx);
    }

    // Parse all loose .gpx and .git tar archives in parallel and match to clips.
    let gpx_entries = load_all_gpx_entries(dcim_root);
    // Stores (match_quality, sample_count, ParsedGpx) where quality 2 = exact prefix, 1 = tolerance match.
    let mut matched_gpx: Vec<Option<(u8, usize, ParsedGpx)>> =
        (0..total_clips).map(|_| None).collect();

    for entry in gpx_entries {
        let mut match_info: Option<(usize, u8)> = None;

        // 1. Exact filename prefix match.
        if let Some(ref p) = entry.file_prefix {
            if let Some(&idx) = prefix_to_clip.get(p) {
                match_info = Some((idx, 2));
            }
        }
        // 2. Exact $GPSCAMTIME prefix match.
        if match_info.is_none() {
            if let Some(ref p) = entry.parsed.cam_time_prefix {
                if let Some(&idx) = prefix_to_clip.get(p) {
                    match_info = Some((idx, 2));
                }
            }
        }
        // 3. Nearest clip within ±3s of $GPSCAMTIME (or filename timestamp fallback).
        if match_info.is_none() {
            let candidate_dt = entry
                .parsed
                .cam_time_prefix
                .as_deref()
                .and_then(parse_prefix_dt)
                .or_else(|| entry.file_prefix.as_deref().and_then(parse_prefix_dt));
            if let Some(dt) = candidate_dt {
                let target_epoch = dt.and_utc().timestamp();
                let pos = raw_clips.partition_point(|c| c.start_epoch < target_epoch);
                let mut best: Option<(usize, i64)> = None;
                for i in [pos.checked_sub(1), Some(pos)].into_iter().flatten() {
                    if let Some(clip) = raw_clips.get(i) {
                        let diff = (clip.start_epoch - target_epoch).abs();
                        if diff <= GPX_PREFIX_TOLERANCE_SEC {
                            if best.map(|(_, bd)| diff < bd).unwrap_or(true) {
                                best = Some((i, diff));
                            }
                        }
                    }
                }
                if let Some((idx, _)) = best {
                    match_info = Some((idx, 1));
                }
            }
        }

        if let Some((clip_idx, quality)) = match_info {
            let score = entry.parsed.gps.len() + entry.parsed.gsensor_raw.len();
            let replace = match &matched_gpx[clip_idx] {
                None => true,
                Some((existing_q, existing_score, _)) => {
                    quality > *existing_q || (quality == *existing_q && score > *existing_score)
                }
            };
            if replace {
                matched_gpx[clip_idx] = Some((quality, score, entry.parsed));
            }
        }
    }

    // Group clips into trips (> 300s gap starts a new trip).
    let mut trip_ranges: Vec<(usize, usize)> = Vec::new();
    if !raw_clips.is_empty() {
        let mut trip_start = 0usize;
        for i in 1..raw_clips.len() {
            let prev_end = raw_clips[i - 1].start_epoch as f64 + raw_clips[i - 1].duration_sec;
            let curr_start = raw_clips[i].start_epoch as f64;
            if curr_start - prev_end > TRIP_GAP_THRESHOLD_SEC {
                trip_ranges.push((trip_start, i));
                trip_start = i;
            }
        }
        trip_ranges.push((trip_start, raw_clips.len()));
    }

    let all_photos = load_all_photos(dcim_root);
    let mut trips = Vec::with_capacity(trip_ranges.len());
    let mut details: HashMap<String, TripDetail> = HashMap::with_capacity(trip_ranges.len());

    // Precompute trip index per clip for fast photo matching.
    let mut clip_to_trip: Vec<(usize, f64)> = vec![(0, 0.0); total_clips];

    for (trip_idx, &(start_i, end_i)) in trip_ranges.iter().enumerate() {
        let trip_id = format!("trip-{}", trip_idx + 1);
        let mut clips = Vec::with_capacity(end_i - start_i);
        let mut gps_samples = Vec::new();
        let mut raw_gsensor: Vec<(f64, f64, f64, f64)> = Vec::new();

        let mut cumulative_offset = 0.0_f64;
        let mut last_valid_fix: Option<(f64, f64, f64)> = None;

        for ci in start_i..end_i {
            let rc = &raw_clips[ci];
            let clip_offset = cumulative_offset;
            clip_to_trip[ci] = (trip_idx, clip_offset);
            let mut clip_has_gps = false;

            if let Some((_, _, ref parsed)) = matched_gpx[ci] {
                let cam_offset_sec =
                    compute_cam_time_offset_sec(parsed.cam_time_prefix.as_deref(), rc.start_epoch);
                for g in &parsed.gps {
                    let t_sec = (clip_offset + cam_offset_sec + g.t_sec).max(clip_offset);
                    if g.valid && (g.lat.abs() > 1e-6 || g.lon.abs() > 1e-6) {
                        clip_has_gps = true;
                        last_valid_fix = Some((g.lat, g.lon, g.heading_deg));
                        gps_samples.push(GpsSample {
                            t_sec,
                            lat: g.lat,
                            lon: g.lon,
                            speed_kmh: g.speed_kmh,
                            heading_deg: g.heading_deg,
                            valid: true,
                        });
                    } else {
                        let (lat, lon, heading_deg) = last_valid_fix.unwrap_or((0.0, 0.0, 0.0));
                        gps_samples.push(GpsSample {
                            t_sec,
                            lat,
                            lon,
                            speed_kmh: 0.0,
                            heading_deg,
                            valid: false,
                        });
                    }
                }
                for &(t_rel, x, y, z) in &parsed.gsensor_raw {
                    raw_gsensor.push((clip_offset + t_rel, x, y, z));
                }
            }

            clips.push(ClipEntry {
                id: rc.prefix.clone(),
                front_rel_path: format!("200video/front/{}", rc.front_file),
                rear_rel_path: rc.rear_rel_path.clone(),
                start_local_iso: format_local_iso(rc.start_dt),
                trip_offset_sec: clip_offset,
                duration_sec: rc.duration_sec,
                has_gps: clip_has_gps,
            });

            cumulative_offset += rc.duration_sec;
        }

        // Compute per-trip median gravity and normalized delta-g.
        let mut norms: Vec<f64> = raw_gsensor
            .iter()
            .map(|&(_, x, y, z)| (x * x + y * y + z * z).sqrt())
            .collect();
        let median_gravity = compute_median(&mut norms);

        let gsensor_samples: Vec<GsensorSample> = raw_gsensor
            .into_iter()
            .map(|(t_sec, x, y, z)| {
                let norm = (x * x + y * y + z * z).sqrt();
                let norm_delta_g = if median_gravity > 1e-6 {
                    (norm - median_gravity).abs() / median_gravity
                } else {
                    0.0
                };
                GsensorSample {
                    t_sec,
                    x,
                    y,
                    z,
                    norm_delta_g,
                }
            })
            .collect();

        // Distance, max speed, and downsampled overview path from valid GPS samples.
        let valid_gps: Vec<&GpsSample> = gps_samples.iter().filter(|g| g.valid).collect();
        let has_gps = !valid_gps.is_empty();
        let mut distance_km = 0.0_f64;
        let mut max_speed_kmh = 0.0_f64;
        for w in valid_gps.windows(2) {
            distance_km += haversine_km(w[0].lat, w[0].lon, w[1].lat, w[1].lon);
        }
        for s in &valid_gps {
            if s.speed_kmh > max_speed_kmh {
                max_speed_kmh = s.speed_kmh;
            }
        }
        let overview_path = downsample_overview(&valid_gps, OVERVIEW_MAX_POINTS);

        let start_dt = raw_clips[start_i].start_dt;
        let last_rc = &raw_clips[end_i - 1];
        let ms = if last_rc.duration_sec.is_finite() && last_rc.duration_sec >= 0.0 {
            (last_rc.duration_sec * 1000.0).round() as i64
        } else {
            0
        };
        let end_dt = chrono::Duration::try_milliseconds(ms)
            .and_then(|d| last_rc.start_dt.checked_add_signed(d))
            .unwrap_or(last_rc.start_dt);

        let summary = TripSummary {
            id: trip_id.clone(),
            index: trip_idx + 1,
            start_local_iso: format_local_iso(start_dt),
            end_local_iso: format_local_iso(end_dt),
            duration_sec: cumulative_offset,
            distance_km,
            max_speed_kmh,
            clip_count: clips.len(),
            has_gps,
            overview_path,
            photo_pin_count: 0,
            bump_event_count: 0,
        };

        details.insert(
            trip_id,
            TripDetail {
                summary: summary.clone(),
                clips,
                gps_samples,
                gsensor_samples,
                median_gravity,
                event_pins: Vec::new(),
            },
        );
        trips.push(summary);
    }

    // Match 201photo snapshots to trips & deduplicate front/rear pairs within ±2s.
    let mut photos_by_trip: HashMap<String, Vec<(f64, &RawPhoto)>> = HashMap::new();
    for photo in &all_photos {
        let clip_idx = prefix_to_clip.get(&photo.clip_prefix).copied().or_else(|| {
            let target = photo.clip_dt.and_utc().timestamp();
            let pos = raw_clips.partition_point(|c| c.start_epoch <= target);
            let prev = pos.checked_sub(1)?;
            let clip = &raw_clips[prev];
            if (target - clip.start_epoch) as f64 <= clip.duration_sec + 5.0 {
                Some(prev)
            } else {
                None
            }
        });
        let Some(ci) = clip_idx else {
            continue;
        };
        let (trip_idx, clip_offset) = clip_to_trip[ci];
        let trip_id = trips[trip_idx].id.clone();
        let t_sec = (clip_offset + photo.offset_sec).min(trips[trip_idx].duration_sec);
        photos_by_trip
            .entry(trip_id)
            .or_default()
            .push((t_sec, photo));
    }

    for (trip_id, mut list) in photos_by_trip {
        list.sort_by(|a, b| {
            a.0.partial_cmp(&b.0)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.1.is_front.cmp(&a.1.is_front))
        });

        let Some(detail) = details.get_mut(&trip_id) else {
            continue;
        };
        let valid_gps: Vec<&GpsSample> = detail.gps_samples.iter().filter(|g| g.valid).collect();

        let mut pins: Vec<EventPin> = Vec::new();
        for (t_sec, photo) in list {
            let merged = pins.iter_mut().rev().find(|pin| {
                (pin.t_sec - t_sec).abs() <= PHOTO_DEDUP_TOLERANCE_SEC
                    && ((photo.is_front && pin.front_photo_rel_path.is_none())
                        || (!photo.is_front && pin.rear_photo_rel_path.is_none()))
            });

            if let Some(pin) = merged {
                if photo.is_front {
                    pin.front_photo_rel_path = Some(photo.rel_path.clone());
                } else {
                    pin.rear_photo_rel_path = Some(photo.rel_path.clone());
                }
            } else {
                let coords = interpolate_gps_at(&valid_gps, t_sec);
                let pin_num = pins.len() + 1;
                pins.push(EventPin {
                    id: format!("{trip_id}-pin-{pin_num}"),
                    t_sec,
                    lat: coords.map(|c| c.0),
                    lon: coords.map(|c| c.1),
                    front_photo_rel_path: if photo.is_front {
                        Some(photo.rel_path.clone())
                    } else {
                        None
                    },
                    rear_photo_rel_path: if !photo.is_front {
                        Some(photo.rel_path.clone())
                    } else {
                        None
                    },
                    label: format!("Event #{pin_num}"),
                });
            }
        }
        detail.event_pins = pins;
    }

    let mut incidents: Vec<CatalogIncident> = Vec::new();
    for trip in &mut trips {
        if let Some(detail) = details.get_mut(&trip.id) {
            let photo_pin_count = detail.event_pins.len();
            let bump_event_count = count_clustered_bumps(
                &detail.gsensor_samples,
                &detail.event_pins,
                DEFAULT_BUMP_THRESHOLD_G,
                BUMP_COOLDOWN_SEC,
                BUMP_PHOTO_DEDUP_SEC,
            );
            trip.photo_pin_count = photo_pin_count;
            trip.bump_event_count = bump_event_count;
            detail.summary.photo_pin_count = photo_pin_count;
            detail.summary.bump_event_count = bump_event_count;

            incidents.extend(extract_trip_catalog_incidents(
                trip,
                detail,
                CATALOG_BUMP_FLOOR_G,
                BUMP_COOLDOWN_SEC,
                BUMP_PHOTO_DEDUP_SEC,
            ));
        }
    }

    incidents.sort_by(|a, b| {
        b.trip_start_local_iso
            .cmp(&a.trip_start_local_iso)
            .then_with(|| {
                b.t_sec
                    .partial_cmp(&a.t_sec)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });

    let catalog = DriveCatalog {
        dcim_root: dcim_root.to_string_lossy().to_string(),
        media_base_url: media_base_url.to_string(),
        media_token: media_token.to_string(),
        trips,
        total_clips,
        incidents,
    };

    Ok((catalog, details))
}

fn nearest_valid_speed_kmh(gps_samples: &[GpsSample], t_sec: f64, max_delta_sec: f64) -> Option<f64> {
    let mut best_dist = max_delta_sec;
    let mut best_speed: Option<f64> = None;
    for s in gps_samples {
        if !s.valid || !s.speed_kmh.is_finite() {
            continue;
        }
        let d = (s.t_sec - t_sec).abs();
        if d <= best_dist {
            best_dist = d;
            best_speed = Some(s.speed_kmh);
        }
    }
    best_speed
}

fn local_peak_g(gsensor_samples: &[GsensorSample], t_sec: f64, window_sec: f64) -> Option<f64> {
    let mut peak: Option<f64> = None;
    for s in gsensor_samples {
        if !s.norm_delta_g.is_finite() {
            continue;
        }
        if (s.t_sec - t_sec).abs() <= window_sec {
            peak = Some(match peak {
                Some(p) => p.max(s.norm_delta_g),
                None => s.norm_delta_g,
            });
        }
    }
    peak
}

fn extract_trip_catalog_incidents(
    trip: &TripSummary,
    detail: &TripDetail,
    bump_floor_g: f64,
    cooldown_sec: f64,
    photo_dedup_sec: f64,
) -> Vec<CatalogIncident> {
    let mut out = Vec::new();

    for pin in &detail.event_pins {
        out.push(CatalogIncident {
            id: pin.id.clone(),
            trip_id: trip.id.clone(),
            trip_index: trip.index,
            trip_start_local_iso: trip.start_local_iso.clone(),
            kind: "photo".to_string(),
            t_sec: pin.t_sec,
            label: pin.label.clone(),
            peak_g: local_peak_g(&detail.gsensor_samples, pin.t_sec, photo_dedup_sec),
            speed_kmh: nearest_valid_speed_kmh(&detail.gps_samples, pin.t_sec, 5.0),
            front_photo_rel_path: pin.front_photo_rel_path.clone(),
            rear_photo_rel_path: pin.rear_photo_rel_path.clone(),
        });
    }

    let mut spikes: Vec<(f64, f64)> = detail
        .gsensor_samples
        .iter()
        .filter(|s| s.norm_delta_g.is_finite() && s.norm_delta_g >= bump_floor_g)
        .map(|s| (s.t_sec, s.norm_delta_g))
        .collect();
    spikes.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

    let mut clusters: Vec<(f64, f64)> = Vec::new(); // (peak_t_sec, peak_g)
    for (t_sec, g) in spikes {
        if let Some(last) = clusters.last_mut() {
            if t_sec - last.0 <= cooldown_sec {
                if g > last.1 {
                    *last = (t_sec, g);
                }
                continue;
            }
        }
        clusters.push((t_sec, g));
    }

    let mut bump_num = 0usize;
    for (t_sec, peak_g) in clusters {
        let near_photo = detail
            .event_pins
            .iter()
            .any(|pin| (pin.t_sec - t_sec).abs() <= photo_dedup_sec);
        if near_photo {
            continue;
        }
        bump_num += 1;
        out.push(CatalogIncident {
            id: format!("{}-bump-{bump_num}", trip.id),
            trip_id: trip.id.clone(),
            trip_index: trip.index,
            trip_start_local_iso: trip.start_local_iso.clone(),
            kind: "bump".to_string(),
            t_sec,
            label: "G-Sensor Bump".to_string(),
            peak_g: Some(peak_g),
            speed_kmh: nearest_valid_speed_kmh(&detail.gps_samples, t_sec, 5.0),
            front_photo_rel_path: None,
            rear_photo_rel_path: None,
        });
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn make_box(fourcc: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let size = (8 + payload.len()) as u32;
        let mut out = Vec::with_capacity(size as usize);
        out.extend_from_slice(&size.to_be_bytes());
        out.extend_from_slice(fourcc);
        out.extend_from_slice(payload);
        out
    }

    fn make_mp4_bytes(duration_ms: u32) -> Vec<u8> {
        let ftyp = make_box(b"ftyp", b"isom\x00\x00\x02\x00isom");
        let mut mvhd_payload = vec![0u8; 100];
        mvhd_payload[0] = 0;
        mvhd_payload[12..16].copy_from_slice(&1000u32.to_be_bytes());
        mvhd_payload[16..20].copy_from_slice(&duration_ms.to_be_bytes());
        let mvhd = make_box(b"mvhd", &mvhd_payload);
        let moov = make_box(b"moov", &mvhd);
        let mut data = Vec::new();
        data.extend_from_slice(&ftyp);
        data.extend_from_slice(&moov);
        data
    }

    fn write_file(path: &Path, bytes: &[u8]) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("create parent dirs");
        }
        let mut f = fs::File::create(path).expect("create file");
        f.write_all(bytes).expect("write bytes");
    }

    fn make_tar_with_entries(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let buf = Vec::new();
        let mut builder = tar::Builder::new(buf);
        for (name, data) in entries {
            let mut header = tar::Header::new_gnu();
            header.set_size(data.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            builder
                .append_data(&mut header, *name, *data)
                .expect("append tar entry");
        }
        builder.into_inner().expect("finish tar")
    }

    #[test]
    fn test_trip_grouping_300s_gap_and_prefix_tolerance_and_photo_dedup() {
        let root = std::env::temp_dir().join(format!("ddpai_idx_test_{}", uuid::Uuid::new_v4()));
        let front_dir = root.join("200video").join("front");
        let rear_dir = root.join("200video").join("rear");
        let gps_dir = root.join("203gps");
        let tar_dir = gps_dir.join("tar");
        let photo_front = root.join("201photo").join("front");
        let photo_rear = root.join("201photo").join("rear");

        let mp4_60 = make_mp4_bytes(60_000);
        // Trip 1: clip 1 at 12:00:00 (60s), clip 2 at 12:01:10 (60s, 10s gap -> same trip)
        write_file(&front_dir.join("20261228120000_0060.mp4"), &mp4_60);
        write_file(&rear_dir.join("20261228120000_0060_A.mp4"), &mp4_60);
        write_file(&front_dir.join("20261228120110_0060.mp4"), &mp4_60);
        write_file(&rear_dir.join("20261228120110_0060_A.mp4"), &mp4_60);

        // Trip 2: clip 3 at 12:07:15 (60s, 305s gap after clip 2 ends at 12:02:10 -> new trip!)
        write_file(&front_dir.join("20261228120715_0060.mp4"), &mp4_60);

        // GPX inside tar archive skewed by +2s from clip 1's prefix (20261228120000 vs 20261228120002)
        let mut gpx_tar = String::new();
        gpx_tar.push_str("$GPSCAMTIME 20261228120002\n");
        for i in 0..250 {
            let lat_min = 8.9000 + (i as f64) * 0.001;
            let hh = 5 + (i / 3600);
            let mm = (i % 3600) / 60;
            let ss = i % 60;
            gpx_tar.push_str(&format!(
                "$GPRMC,{hh:02}{mm:02}{ss:02}.000,A,06{lat_min:08.5},S,10641.57500,E,15.00,180.00,281226,,,A,V*00\n"
            ));
        }
        gpx_tar.push_str("$GSENSOR,0,0,1000,1798459200000\n");
        gpx_tar.push_str("$GSENSOR,0,0,1000,1798459200500\n");
        gpx_tar.push_str("$GSENSOR,0,0,1500,1798459201000\n");

        let tar_bytes = make_tar_with_entries(&[("20261228120002_0060.gpx", gpx_tar.as_bytes())]);
        write_file(&tar_dir.join("batch.git"), &tar_bytes);

        // Loose GPX for clip 2
        let mut gpx_loose = String::new();
        gpx_loose.push_str("$GPSCAMTIME 20261228120110\n");
        gpx_loose.push_str(
            "$GPRMC,050110.000,A,0609.20000,S,10641.57500,E,20.00,180.00,281226,,,A,V*00\n",
        );
        gpx_loose.push_str("$GSENSOR,0,0,1000,1798459270000\n");
        write_file(&gps_dir.join("20261228120110_0060.gpx"), gpx_loose.as_bytes());

        // Event photos within 1s of each other (G_ front at +15s, U_ rear at +16s) -> 1 deduplicated EventPin
        write_file(&photo_front.join("G_20261228120000_015_0005_L.jpg"), b"frontjpg");
        write_file(&photo_rear.join("U_20261228120000_016_0005_L.jpg"), b"rearjpg");

        let res = index_dcim(&root, "http://127.0.0.1:9999", "tok123");
        let _ = fs::remove_dir_all(&root);

        let (catalog, details) = res.expect("index_dcim should succeed");
        assert_eq!(catalog.total_clips, 3);
        assert_eq!(catalog.trips.len(), 2, "expected 2 trips split by 305s gap");
        assert_eq!(catalog.trips[0].clip_count, 2);
        assert_eq!(catalog.trips[1].clip_count, 1);

        // Skewed +2s gpx in tar must match clip 1 and produce >200 raw samples downsampled to <=200
        let t0 = &details[&catalog.trips[0].id];
        assert!(t0.summary.has_gps);
        assert!(t0.clips[0].has_gps, "skewed +2s tar gpx should match clip 1");
        assert!(t0.clips[0].rear_rel_path.is_some());
        assert!(
            t0.summary.overview_path.len() <= 200 && !t0.summary.overview_path.is_empty(),
            "overview_path len={}",
            t0.summary.overview_path.len()
        );

        // EventPin dedup
        assert_eq!(t0.event_pins.len(), 1, "G_ and U_ within 2s must merge");
        assert!(t0.event_pins[0].front_photo_rel_path.is_some());
        assert!(t0.event_pins[0].rear_photo_rel_path.is_some());
        assert!(t0.event_pins[0].lat.is_some() && t0.event_pins[0].lon.is_some());

        // median_gravity of [1000, 1000, 1000, 1500] -> 1000.0
        assert!(
            (t0.median_gravity - 1000.0).abs() < 1e-3,
            "median_gravity={}",
            t0.median_gravity
        );
        assert_eq!(t0.gsensor_samples.len(), 4);
        assert!(
            t0.gsensor_samples
                .iter()
                .any(|s| (s.norm_delta_g - 0.5).abs() < 1e-3),
            "expected norm_delta_g == 0.5 for 1500 sample"
        );
        // Summary incident counts: 1 photo pin at +15s, 1 bump cluster at +1s (0.5g >= 0.35g, >3s from photo)
        assert_eq!(catalog.trips[0].photo_pin_count, 1);
        assert_eq!(catalog.trips[0].bump_event_count, 1);
        assert_eq!(t0.summary.photo_pin_count, 1);
        assert_eq!(t0.summary.bump_event_count, 1);
        assert_eq!(catalog.trips[1].photo_pin_count, 0);
        assert_eq!(catalog.trips[1].bump_event_count, 0);
    }

    #[test]
    fn test_count_clustered_bumps_cooldown_and_photo_dedup() {
        let gsensor = vec![
            GsensorSample { t_sec: 1.0, x: 0.0, y: 0.0, z: 0.0, norm_delta_g: 0.20 }, // below threshold
            GsensorSample { t_sec: 10.0, x: 0.0, y: 0.0, z: 0.0, norm_delta_g: 0.40 }, // cluster 1 start
            GsensorSample { t_sec: 14.0, x: 0.0, y: 0.0, z: 0.0, norm_delta_g: 0.60 }, // same cluster (<= 8s)
            GsensorSample { t_sec: 18.0, x: 0.0, y: 0.0, z: 0.0, norm_delta_g: 0.42 }, // same cluster (18-10 <= 8s)
            GsensorSample { t_sec: 19.0, x: 0.0, y: 0.0, z: 0.0, norm_delta_g: 0.55 }, // cluster 2 start (> 8s)
            GsensorSample { t_sec: 48.0, x: 0.0, y: 0.0, z: 0.0, norm_delta_g: 0.70 }, // deduped by photo at 50.0 (±3s)
            GsensorSample { t_sec: 53.0, x: 0.0, y: 0.0, z: 0.0, norm_delta_g: 0.70 }, // deduped by photo at 50.0 (±3s)
            GsensorSample { t_sec: 54.0, x: 0.0, y: 0.0, z: 0.0, norm_delta_g: 0.36 }, // cluster 3 (>3s from photo)
        ];
        let photo_pins = vec![EventPin {
            id: "p1".to_string(),
            t_sec: 50.0,
            lat: None,
            lon: None,
            front_photo_rel_path: None,
            rear_photo_rel_path: None,
            label: "Event #1".to_string(),
        }];
        assert_eq!(count_clustered_bumps(&gsensor, &photo_pins, 0.35, 8.0, 3.0), 3);
    }

    #[test]
    fn test_extract_trip_catalog_incidents_floor_cooldown_dedup_and_telemetry() {
        let summary = TripSummary {
            id: "trip-1".to_string(),
            index: 1,
            start_local_iso: "2026-12-28T20:00:00".to_string(),
            end_local_iso: "2026-12-28T20:10:00".to_string(),
            duration_sec: 600.0,
            distance_km: 12.0,
            max_speed_kmh: 95.0,
            clip_count: 10,
            has_gps: true,
            overview_path: vec![],
            photo_pin_count: 1,
            bump_event_count: 1,
        };
        let detail = TripDetail {
            summary: summary.clone(),
            clips: vec![],
            gps_samples: vec![
                GpsSample { t_sec: 10.0, lat: -6.2, lon: 106.8, speed_kmh: 72.0, heading_deg: 0.0, valid: true },
                GpsSample { t_sec: 50.0, lat: -6.21, lon: 106.81, speed_kmh: 90.0, heading_deg: 0.0, valid: true },
            ],
            gsensor_samples: vec![
                GsensorSample { t_sec: 5.0, x: 0.0, y: 0.0, z: 0.0, norm_delta_g: 0.24 }, // below 0.25 floor
                GsensorSample { t_sec: 10.0, x: 0.0, y: 0.0, z: 0.0, norm_delta_g: 0.28 }, // cluster 1
                GsensorSample { t_sec: 13.0, x: 0.0, y: 0.0, z: 0.0, norm_delta_g: 0.34 }, // merges into cluster 1 (peak 0.34)
                GsensorSample { t_sec: 51.0, x: 0.0, y: 0.0, z: 0.0, norm_delta_g: 0.55 }, // within ±3s of photo at 50s -> deduped
            ],
            median_gravity: 1.0,
            event_pins: vec![EventPin {
                id: "trip-1-pin-1".to_string(),
                t_sec: 50.0,
                lat: Some(-6.21),
                lon: Some(106.81),
                front_photo_rel_path: Some("201photo/front/a.jpg".to_string()),
                rear_photo_rel_path: None,
                label: "Event #1".to_string(),
            }],
        };

        let incidents = extract_trip_catalog_incidents(&summary, &detail, 0.25, 8.0, 3.0);
        assert_eq!(incidents.len(), 2);

        let photo = incidents.iter().find(|i| i.kind == "photo").unwrap();
        assert_eq!(photo.t_sec, 50.0);
        assert_eq!(photo.peak_g, Some(0.55));
        assert_eq!(photo.speed_kmh, Some(90.0));
        assert_eq!(photo.front_photo_rel_path.as_deref(), Some("201photo/front/a.jpg"));

        let bump = incidents.iter().find(|i| i.kind == "bump").unwrap();
        assert_eq!(bump.t_sec, 13.0);
        assert_eq!(bump.peak_g, Some(0.34));
        assert_eq!(bump.speed_kmh, Some(72.0));
    }

    #[test]
    #[ignore]
    fn test_index_real_d_dcim() {
        let root = PathBuf::from(r"D:\DCIM");
        if !root.join("200video").join("front").is_dir() {
            println!("D:\\DCIM not mounted, skipping");
            return;
        }
        let start = std::time::Instant::now();
        let (catalog, details) =
            index_dcim(&root, "http://127.0.0.1:0", "smoke-token").expect("index D:\\DCIM");
        let elapsed = start.elapsed();
        println!(
            "Indexed D:\\DCIM in {:.2}s: {} clips across {} trips",
            elapsed.as_secs_f64(),
            catalog.total_clips,
            catalog.trips.len()
        );
        for t in &catalog.trips {
            let d = &details[&t.id];
            let valid: Vec<&GpsSample> = d.gps_samples.iter().filter(|g| g.valid).collect();
            let mut max_jump = 0.0_f64;
            let mut max_pair = ((0.0, 0.0, 0.0), (0.0, 0.0, 0.0));
            for w in valid.windows(2) {
                let j = haversine_km(w[0].lat, w[0].lon, w[1].lat, w[1].lon);
                if j > max_jump {
                    max_jump = j;
                    max_pair = ((w[0].t_sec, w[0].lat, w[0].lon), (w[1].t_sec, w[1].lat, w[1].lon));
                }
            }
            println!(
                "  Trip {}: {} clips, {:.1}s, {:.2} km, max {:.1} km/h, gps={}, valid_pts={}, max_jump={:.2}km {:?}->{:?}, overview={} pts, pins={}, median_g={:.1}",
                t.index,
                t.clip_count,
                t.duration_sec,
                t.distance_km,
                t.max_speed_kmh,
                t.has_gps,
                valid.len(),
                max_jump,
                max_pair.0,
                max_pair.1,
                t.overview_path.len(),
                d.event_pins.len(),
                d.median_gravity
            );
        }
        assert!(catalog.trips.len() >= 1);
        assert!(catalog.total_clips >= 1);
    }

    #[test]
    fn test_compute_cam_time_offset_sec() {
        let base_epoch = parse_prefix_dt("20261228200644")
            .unwrap()
            .and_utc()
            .timestamp();
        assert_eq!(
            compute_cam_time_offset_sec(Some("20261228200645"), base_epoch),
            1.0
        );
        assert_eq!(
            compute_cam_time_offset_sec(Some("20261228200642"), base_epoch),
            -2.0
        );
        assert_eq!(compute_cam_time_offset_sec(None, base_epoch), 0.0);
        assert_eq!(
            compute_cam_time_offset_sec(Some("20261228200700"), base_epoch),
            0.0
        );
    }
}
