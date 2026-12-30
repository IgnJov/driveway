use crate::exporter::build_trip_gpx;
use crate::models::{ArchiveTripResult, LibraryMetadata, TripBookmark, TripDetail};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io;
use std::path::{Component, Path, PathBuf};

const MAX_NAME_LEN: usize = 80;
const MAX_NOTE_LEN: usize = 1000;
const MAX_BOOKMARK_LABEL_LEN: usize = 80;
const MAX_FOLDER_SUFFIX_LEN: usize = 36;

fn truncate_chars(raw: &str, max_chars: usize) -> String {
    raw.chars().take(max_chars).collect()
}

fn validate_trip_key(trip_key: &str) -> Result<String, String> {
    let trimmed = trip_key.trim();
    if trimmed.is_empty() {
        return Err("Trip key cannot be empty.".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn load_library(path: &Path) -> LibraryMetadata {
    let Ok(raw) = fs::read_to_string(path) else {
        return LibraryMetadata::default();
    };
    serde_json::from_str::<LibraryMetadata>(&raw).unwrap_or_default()
}

pub fn save_library(path: &Path, data: &LibraryMetadata) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("failed to create library directory: {e}"))?;
        }
    }

    let json = serde_json::to_string_pretty(data)
        .map_err(|e| format!("failed to serialize library metadata: {e}"))?;

    let tmp_path = path.with_file_name(format!("library.{}.json.tmp", uuid::Uuid::new_v4()));
    fs::write(&tmp_path, json.as_bytes())
        .map_err(|e| format!("failed to write temp library file: {e}"))?;

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("failed to commit library file: {err}"));
    }

    Ok(())
}

pub fn save_trip_metadata(
    path: &Path,
    trip_key: &str,
    name: Option<String>,
    note: Option<String>,
) -> Result<LibraryMetadata, String> {
    let key = validate_trip_key(trip_key)?;
    let mut data = load_library(path);

    if let Some(raw_name) = name {
        let trimmed = truncate_chars(raw_name.trim(), MAX_NAME_LEN);
        if trimmed.is_empty() {
            data.trip_names.remove(&key);
        } else {
            data.trip_names.insert(key.clone(), trimmed);
        }
    }

    if let Some(raw_note) = note {
        let trimmed = truncate_chars(raw_note.trim(), MAX_NOTE_LEN);
        if trimmed.is_empty() {
            data.trip_notes.remove(&key);
        } else {
            data.trip_notes.insert(key, trimmed);
        }
    }

    save_library(path, &data)?;
    Ok(data)
}

pub fn add_bookmark(
    path: &Path,
    trip_key: &str,
    t_sec: f64,
    label: String,
) -> Result<LibraryMetadata, String> {
    let key = validate_trip_key(trip_key)?;
    if !t_sec.is_finite() || t_sec < 0.0 {
        return Err("Bookmark timestamp must be a finite non-negative number.".to_string());
    }
    let clean_label = truncate_chars(label.trim(), MAX_BOOKMARK_LABEL_LEN);
    let final_label = if clean_label.is_empty() {
        "Bookmark".to_string()
    } else {
        clean_label
    };

    let mut data = load_library(path);
    data.bookmarks.push(TripBookmark {
        id: uuid::Uuid::new_v4().to_string(),
        trip_key: key,
        t_sec,
        label: final_label,
        created_at_iso: chrono::Utc::now().to_rfc3339(),
    });
    data.bookmarks.sort_by(|a, b| {
        a.trip_key
            .cmp(&b.trip_key)
            .then_with(|| a.t_sec.partial_cmp(&b.t_sec).unwrap_or(std::cmp::Ordering::Equal))
    });

    save_library(path, &data)?;
    Ok(data)
}

pub fn delete_bookmark(path: &Path, bookmark_id: &str) -> Result<LibraryMetadata, String> {
    let target = bookmark_id.trim();
    if target.is_empty() {
        return Err("Bookmark ID cannot be empty.".to_string());
    }
    let mut data = load_library(path);
    data.bookmarks.retain(|b| b.id != target);
    save_library(path, &data)?;
    Ok(data)
}

fn sanitize_folder_suffix(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_underscore = false;
    for ch in raw.trim().chars() {
        if out.len() >= MAX_FOLDER_SUFFIX_LEN {
            break;
        }
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
            prev_underscore = ch == '_';
        } else if ch.is_whitespace() && !prev_underscore && !out.is_empty() {
            out.push('_');
            prev_underscore = true;
        }
    }
    out.trim_matches('_').to_string()
}

fn build_archive_dir_name(trip: &TripDetail, custom_name: Option<&str>) -> String {
    let stamp: String = trip
        .summary
        .start_local_iso
        .chars()
        .filter_map(|c| match c {
            '-' | ':' => None,
            'T' | ' ' => Some('_'),
            other if other.is_ascii_alphanumeric() || other == '_' => Some(other),
            _ => None,
        })
        .take(13)
        .collect();
    let base = if stamp.is_empty() {
        format!("DriveWay_Trip{}", trip.summary.index + 1)
    } else {
        format!("DriveWay_Trip{}_{}", trip.summary.index + 1, stamp)
    };
    if let Some(raw) = custom_name {
        let suffix = sanitize_folder_suffix(raw);
        if !suffix.is_empty() {
            return format!("{base}_{suffix}");
        }
    }
    base
}

fn allocate_unique_dir(parent: &Path, base_name: &str) -> Result<PathBuf, String> {
    let initial = parent.join(base_name);
    if !initial.exists() {
        fs::create_dir_all(&initial)
            .map_err(|e| format!("Failed to create archive folder: {e}"))?;
        return Ok(initial);
    }
    for n in 2..=999 {
        let candidate = parent.join(format!("{base_name}_{n}"));
        if !candidate.exists() {
            fs::create_dir_all(&candidate)
                .map_err(|e| format!("Failed to create archive folder: {e}"))?;
            return Ok(candidate);
        }
    }
    Err("Could not allocate a unique archive folder name.".to_string())
}

fn join_safe_rel_path(root: &Path, raw_rel: &str) -> Result<PathBuf, String> {
    let trimmed = raw_rel.trim_start_matches('/').trim_start_matches('\\');
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(format!("Invalid relative path: {raw_rel}"));
    }
    let mut out = root.to_path_buf();
    for seg in trimmed.split(['/', '\\']) {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains(':') {
            return Err(format!("Unsafe path traversal rejected: {raw_rel}"));
        }
        match Path::new(seg).components().next() {
            Some(Component::Normal(_)) => out.push(seg),
            _ => return Err(format!("Invalid path segment: {raw_rel}")),
        }
    }
    Ok(out)
}

const MAX_GPX_ENTRY_BYTES: u64 = 16 * 1024 * 1024;

fn copy_rel_file(
    dcim_root: &Path,
    archive_dir: &Path,
    rel_path: &str,
    required: bool,
) -> Result<Option<u64>, String> {
    let src = join_safe_rel_path(dcim_root, rel_path)?;
    if !src.is_file() {
        if required {
            return Err(format!("Source file missing: {}", src.display()));
        }
        return Ok(None);
    }
    let canon_root = fs::canonicalize(dcim_root)
        .map_err(|e| format!("DCIM root unavailable: {e}"))?;
    let canon_src = fs::canonicalize(&src)
        .map_err(|e| format!("Source file unreadable: {e}"))?;
    if !canon_src.starts_with(&canon_root) {
        return Err(format!("Source file escapes DCIM root: {rel_path}"));
    }
    let dst = join_safe_rel_path(archive_dir, rel_path)?;
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create {}: {e}", parent.display()))?;
    }
    let bytes = fs::copy(&canon_src, &dst)
        .map_err(|e| format!("Failed to copy {} -> {}: {e}", src.display(), dst.display()))?;
    Ok(Some(bytes))
}

fn extract_14_digit_prefix(raw: &str) -> Option<String> {
    let file_name = raw.rsplit(['/', '\\']).next().unwrap_or(raw);
    if file_name.len() >= 14 && file_name.bytes().take(14).all(|b| b.is_ascii_digit()) {
        Some(file_name[0..14].to_string())
    } else {
        None
    }
}

pub fn archive_trip_blocking(
    dcim_root: &Path,
    trip: &TripDetail,
    dest_parent: &Path,
    custom_name: Option<&str>,
) -> Result<ArchiveTripResult, String> {
    if !dest_parent.is_dir() {
        return Err(format!(
            "Destination directory does not exist: {}",
            dest_parent.display()
        ));
    }

    let dir_name = build_archive_dir_name(trip, custom_name);
    let archive_dir = allocate_unique_dir(dest_parent, &dir_name)?;

    let mut files_copied: usize = 0;
    let mut bytes_copied: u64 = 0;
    let mut prefixes = HashSet::new();

    for clip in &trip.clips {
        if let Some(p) = extract_14_digit_prefix(&clip.id)
            .or_else(|| extract_14_digit_prefix(&clip.front_rel_path))
        {
            prefixes.insert(p);
        }
        if let Some(n) = copy_rel_file(dcim_root, &archive_dir, &clip.front_rel_path, true)? {
            files_copied += 1;
            bytes_copied += n;
        }
        if let Some(rear_rel) = clip.rear_rel_path.as_deref() {
            if let Some(n) = copy_rel_file(dcim_root, &archive_dir, rear_rel, false)? {
                files_copied += 1;
                bytes_copied += n;
            }
        }
    }

    for pin in &trip.event_pins {
        if let Some(rel) = pin.front_photo_rel_path.as_deref() {
            if let Some(n) = copy_rel_file(dcim_root, &archive_dir, rel, false)? {
                files_copied += 1;
                bytes_copied += n;
            }
        }
        if let Some(rel) = pin.rear_photo_rel_path.as_deref() {
            if let Some(n) = copy_rel_file(dcim_root, &archive_dir, rel, false)? {
                files_copied += 1;
                bytes_copied += n;
            }
        }
    }

    // Copy matching loose GPX files and extract matching entries from tar archives.
    let gps_src_dir = dcim_root.join("203gps");
    let gps_dst_dir = archive_dir.join("203gps");
    let mut copied_gpx_names = HashSet::new();

    if !prefixes.is_empty() && gps_src_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&gps_src_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                let is_gpx = path
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|e| e.eq_ignore_ascii_case("gpx"))
                    .unwrap_or(false);
                if !is_gpx {
                    continue;
                }
                let Some(file_name) = path.file_name().and_then(|s| s.to_str()) else {
                    continue;
                };
                if let Some(prefix) = extract_14_digit_prefix(file_name) {
                    if prefixes.contains(&prefix) {
                        let Ok(canon_root) = fs::canonicalize(dcim_root) else {
                            continue;
                        };
                        let Ok(canon_path) = fs::canonicalize(&path) else {
                            continue;
                        };
                        if !canon_path.starts_with(&canon_root) {
                            continue;
                        }
                        fs::create_dir_all(&gps_dst_dir)
                            .map_err(|e| format!("Failed to create 203gps directory: {e}"))?;
                        let dst = gps_dst_dir.join(file_name);
                        let n = fs::copy(&canon_path, &dst)
                            .map_err(|e| format!("Failed to copy GPX {}: {e}", path.display()))?;
                        files_copied += 1;
                        bytes_copied += n;
                        copied_gpx_names.insert(file_name.to_ascii_lowercase());
                    }
                }
            }
        }

        let tar_dir = gps_src_dir.join("tar");
        if let Ok(entries) = fs::read_dir(&tar_dir) {
            for entry in entries.flatten() {
                let tar_path = entry.path();
                if !tar_path.is_file() {
                    continue;
                }
                let is_tar = tar_path
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|e| e.eq_ignore_ascii_case("tar") || e.eq_ignore_ascii_case("git"))
                    .unwrap_or(false);
                if !is_tar {
                    continue;
                }
                let Ok(file) = File::open(&tar_path) else {
                    continue;
                };
                let mut archive = tar::Archive::new(file);
                let Ok(tar_entries) = archive.entries() else {
                    continue;
                };
                for tar_entry_res in tar_entries {
                    use std::io::Read;
                    let Ok(tar_entry) = tar_entry_res else {
                        continue;
                    };
                    if !tar_entry.header().entry_type().is_file() {
                        continue;
                    }
                    let entry_name = match tar_entry.path() {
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
                    if copied_gpx_names.contains(&entry_name.to_ascii_lowercase()) {
                        continue;
                    }
                    let Some(prefix) = extract_14_digit_prefix(&entry_name) else {
                        continue;
                    };
                    if !prefixes.contains(&prefix) {
                        continue;
                    }
                    fs::create_dir_all(&gps_dst_dir)
                        .map_err(|e| format!("Failed to create 203gps directory: {e}"))?;
                    let dst = gps_dst_dir.join(&entry_name);
                    let mut out = File::create(&dst)
                        .map_err(|e| format!("Failed to create GPX {}: {e}", dst.display()))?;
                    let n = io::copy(&mut tar_entry.take(MAX_GPX_ENTRY_BYTES + 1), &mut out)
                        .map_err(|e| format!("Failed to extract GPX {}: {e}", entry_name))?;
                    if n > MAX_GPX_ENTRY_BYTES {
                        drop(out);
                        let _ = fs::remove_file(&dst);
                        continue;
                    }
                    files_copied += 1;
                    bytes_copied += n;
                    copied_gpx_names.insert(entry_name.to_ascii_lowercase());
                }
            }
        }
    }

    if let Ok((gpx_xml, _)) = build_trip_gpx(trip) {
        let route_path = archive_dir.join("route.gpx");
        fs::write(&route_path, gpx_xml.as_bytes())
            .map_err(|e| format!("Failed to write route.gpx: {e}"))?;
        files_copied += 1;
        bytes_copied += gpx_xml.len() as u64;
    }

    Ok(ArchiveTripResult {
        archive_dir: archive_dir.to_string_lossy().into_owned(),
        files_copied,
        bytes_copied,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::indexer::index_dcim;
    use crate::models::{ClipEntry, EventPin, GpsSample, TripSummary};
    use uuid::Uuid;

    fn temp_root(label: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("driveway_{label}_{}", Uuid::new_v4()));
        fs::create_dir_all(&p).expect("create temp dir");
        p
    }

    #[test]
    fn test_library_roundtrip_trip_meta_and_bookmarks() {
        let dir = temp_root("lib");
        let path = dir.join("library.json");

        assert_eq!(load_library(&path), LibraryMetadata::default());

        let key = "2026-12-28T18:41:00";
        let m = save_trip_metadata(
            &path,
            key,
            Some("  Evening Toll Drive  ".to_string()),
            Some("  Heavy rain past exit 12 ".to_string()),
        )
        .expect("save trip meta");
        assert_eq!(m.trip_names.get(key).map(String::as_str), Some("Evening Toll Drive"));
        assert_eq!(m.trip_notes.get(key).map(String::as_str), Some("Heavy rain past exit 12"));

        // Add bookmarks out of order; expect sorted by (trip_key, t_sec)
        let _ = add_bookmark(&path, key, 120.0, "Second".to_string()).expect("add bm 2");
        let m = add_bookmark(&path, key, 15.5, "  ".to_string()).expect("add bm 1");
        assert_eq!(m.bookmarks.len(), 2);
        assert_eq!(m.bookmarks[0].t_sec, 15.5);
        assert_eq!(m.bookmarks[0].label, "Bookmark");
        assert_eq!(m.bookmarks[1].label, "Second");

        // Reject invalid bookmark timestamp
        assert!(add_bookmark(&path, key, -1.0, "bad".to_string()).is_err());

        // Delete bookmark
        let first_id = m.bookmarks[0].id.clone();
        let m = delete_bookmark(&path, &first_id).expect("delete bm");
        assert_eq!(m.bookmarks.len(), 1);

        // Empty strings remove trip name/note keys
        let m = save_trip_metadata(&path, key, Some("   ".to_string()), Some("".to_string()))
            .expect("clear trip meta");
        assert!(!m.trip_names.contains_key(key));
        assert!(!m.trip_notes.contains_key(key));

        // Corrupt JSON falls back to default
        fs::write(&path, "{broken").unwrap();
        assert_eq!(load_library(&path), LibraryMetadata::default());

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn test_archive_trip_creates_reopenable_dcim_layout() {
        let root = temp_root("arch");
        let dcim = root.join("DCIM");
        let dest = root.join("ArchiveOut");
        fs::create_dir_all(dcim.join("200video").join("front")).unwrap();
        fs::create_dir_all(dcim.join("200video").join("rear")).unwrap();
        fs::create_dir_all(dcim.join("201photo").join("front")).unwrap();
        fs::create_dir_all(dcim.join("203gps")).unwrap();
        fs::create_dir_all(&dest).unwrap();

        let front_rel = "200video/front/20261228184100_0060.mp4";
        let rear_rel = "200video/rear/20261228184100_0060.mp4";
        let photo_rel = "201photo/front/G_20261228184100_12_0_L.jpg";
        let gpx_path = dcim.join("203gps").join("20261228184100_0060.gpx");

        fs::write(dcim.join(front_rel), b"fake-mp4-front").unwrap();
        fs::write(dcim.join(rear_rel), b"fake-mp4-rear").unwrap();
        fs::write(dcim.join(photo_rel), b"fake-jpg").unwrap();
        fs::write(&gpx_path, "<gpx version=\"1.1\"></gpx>").unwrap();

        let trip = TripDetail {
            summary: TripSummary {
                id: "trip-0".to_string(),
                index: 0,
                start_local_iso: "2026-12-28T18:41:00".to_string(),
                end_local_iso: "2026-12-28T18:42:00".to_string(),
                duration_sec: 60.0,
                distance_km: 1.2,
                max_speed_kmh: 70.0,
                clip_count: 1,
                has_gps: true,
                overview_path: vec![[-6.29, 106.79, 50.0]],
                photo_pin_count: 1,
                bump_event_count: 0,
            },
            clips: vec![ClipEntry {
                id: "20261228184100".to_string(),
                front_rel_path: front_rel.to_string(),
                rear_rel_path: Some(rear_rel.to_string()),
                start_local_iso: "2026-12-28T18:41:00".to_string(),
                trip_offset_sec: 0.0,
                duration_sec: 60.0,
                has_gps: true,
            }],
            gps_samples: vec![GpsSample {
                t_sec: 0.0,
                lat: -6.29,
                lon: 106.79,
                speed_kmh: 50.0,
                heading_deg: 90.0,
                valid: true,
            }],
            gsensor_samples: vec![],
            median_gravity: 1.0,
            event_pins: vec![EventPin {
                id: "pin-1".to_string(),
                t_sec: 12.0,
                lat: Some(-6.29),
                lon: Some(106.79),
                front_photo_rel_path: Some(photo_rel.to_string()),
                rear_photo_rel_path: None,
                label: "Snapshot".to_string(),
            }],
        };

        let res = archive_trip_blocking(&dcim, &trip, &dest, Some("Toll Run!"))
            .expect("archive trip");
        assert!(res.files_copied >= 4, "expected >=4 files, got {}", res.files_copied);
        let archive_path = PathBuf::from(&res.archive_dir);
        assert!(archive_path.join("route.gpx").is_file());
        assert!(archive_path
            .join("203gps")
            .join("20261228184100_0060.gpx")
            .is_file());

        let (catalog, _) = index_dcim(&archive_path, "http://127.0.0.1:0", "tok")
            .expect("archived folder should reopen cleanly in indexer");
        assert_eq!(catalog.trips.len(), 1);

        let _ = fs::remove_dir_all(root);
    }
}
