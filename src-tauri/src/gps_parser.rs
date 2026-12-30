use crate::models::GpsSample;

const KNOTS_TO_KMH: f64 = 1.852;

#[derive(Debug, Clone, Default)]
pub struct ParsedGpx {
    pub cam_time_prefix: Option<String>,
    pub gps: Vec<GpsSample>,
    /// Raw `$GSENSOR` readings as `(t_rel_sec, x, y, z)`.
    pub gsensor_raw: Vec<(f64, f64, f64, f64)>,
}

fn parse_utc_hhmmss(field: &str) -> Option<f64> {
    if field.len() < 6 {
        return None;
    }
    let hh: f64 = field.get(0..2)?.parse().ok()?;
    let mm: f64 = field.get(2..4)?.parse().ok()?;
    let ss: f64 = field.get(4..)?.parse().ok()?;
    if hh >= 24.0 || mm >= 60.0 || ss >= 61.0 {
        return None;
    }
    Some(hh * 3600.0 + mm * 60.0 + ss)
}

fn parse_nmea_coord(value: &str, hemi: &str, deg_digits: usize, max_deg: f64) -> Option<f64> {
    if value.len() <= deg_digits {
        return None;
    }
    let deg: f64 = value.get(0..deg_digits)?.parse().ok()?;
    let min: f64 = value.get(deg_digits..)?.parse().ok()?;
    if !deg.is_finite() || !min.is_finite() || deg < 0.0 || min < 0.0 || min >= 60.0 {
        return None;
    }
    let mut dec = deg + min / 60.0;
    if !dec.is_finite() || dec.abs() > max_deg {
        return None;
    }
    match hemi {
        "S" | "s" | "W" | "w" => dec = -dec,
        "N" | "n" | "E" | "e" => {}
        _ => return None,
    }
    Some(dec)
}

fn strip_checksum(s: &str) -> &str {
    // Note: DDPAI Mola N3 Pro firmware emits non-standard $GPRMC XOR checksums, so we strip without rejecting.
    s.split('*').next().unwrap_or(s)
}

/// Parses raw DDPAI `.gpx` bytes (NMEA 0183 + `$GPSCAMTIME` + `$GSENSOR` lines).
/// Tolerates trailing non-UTF8 FAT sector bytes, dropped `$GPRMC` seconds, and void `V` fixes.
pub fn parse_gpx_bytes(bytes: &[u8]) -> ParsedGpx {
    let mut result = ParsedGpx::default();

    let mut first_utc_sec: Option<f64> = None;
    let mut prev_utc_abs: f64 = 0.0;
    let mut day_offset_sec: f64 = 0.0;
    let mut last_valid_fix: Option<(f64, f64, f64)> = None;

    let mut first_gsensor_ms: Option<f64> = None;

    for raw_line in bytes.split(|&b| b == b'\n') {
        // Trim trailing \r and leading/trailing ASCII whitespace before checking prefix.
        let trimmed_bytes = match raw_line.iter().position(|b| !b.is_ascii_whitespace()) {
            Some(start) => {
                let end = raw_line
                    .iter()
                    .rposition(|b| !b.is_ascii_whitespace())
                    .map(|i| i + 1)
                    .unwrap_or(start);
                &raw_line[start..end]
            }
            None => continue,
        };

        if trimmed_bytes.first() != Some(&b'$') {
            continue;
        }

        let line = String::from_utf8_lossy(trimmed_bytes);

        // DDPAI terminates valid clip telemetry with $GSENSORENDTIME; bytes after it
        // are often leftover FAT sector slack containing stale NMEA lines from older drives.
        if line.starts_with("$GSENSORENDTIME") {
            break;
        }

        if let Some(rest) = line.strip_prefix("$GPSCAMTIME") {
            let digits: String = rest
                .trim()
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .take(14)
                .collect();
            if digits.len() == 14 && result.cam_time_prefix.is_none() {
                result.cam_time_prefix = Some(digits);
            }
            continue;
        }

        if line.starts_with("$GPRMC,") {
            let fields: Vec<&str> = line.split(',').collect();
            if fields.len() < 8 {
                continue;
            }
            let Some(utc_sec) = parse_utc_hhmmss(fields[1].trim()) else {
                continue;
            };

            let t_sec = match first_utc_sec {
                None => {
                    first_utc_sec = Some(utc_sec);
                    prev_utc_abs = utc_sec;
                    0.0
                }
                Some(first) => {
                    let mut candidate = utc_sec + day_offset_sec;
                    // Handle UTC midnight rollover (e.g. 23:59:59 -> 00:00:01).
                    if candidate < prev_utc_abs - 43_200.0 {
                        let prev_tod = prev_utc_abs - day_offset_sec;
                        if prev_tod > 75_600.0 && utc_sec < 10_800.0 {
                            day_offset_sec += 86_400.0;
                            candidate = utc_sec + day_offset_sec;
                        } else {
                            // Stale out-of-order sector line; skip.
                            continue;
                        }
                    } else if candidate < prev_utc_abs - 2.0 {
                        // Backward timestamp jump (stale FAT slack); skip.
                        continue;
                    }
                    prev_utc_abs = candidate;
                    (candidate - first).max(0.0)
                }
            };

            let status = fields[2].trim();
            if status == "A" {
                let lat = parse_nmea_coord(fields[3].trim(), fields[4].trim(), 2, 90.0);
                let lon = parse_nmea_coord(fields[5].trim(), fields[6].trim(), 3, 180.0);
                if let (Some(lat), Some(lon)) = (lat, lon) {
                    // Never emit valid == true at (0, 0)
                    if lat.abs() > 1e-6 || lon.abs() > 1e-6 {
                        let speed_knots = strip_checksum(fields[7].trim())
                            .parse::<f64>()
                            .ok()
                            .filter(|v| v.is_finite() && *v >= 0.0)
                            .unwrap_or(0.0);
                        let speed_kmh = speed_knots * KNOTS_TO_KMH;
                        let heading_deg = fields
                            .get(8)
                            .and_then(|s| strip_checksum(s.trim()).parse::<f64>().ok())
                            .filter(|v| v.is_finite())
                            .unwrap_or_else(|| last_valid_fix.map(|f| f.2).unwrap_or(0.0));
                        last_valid_fix = Some((lat, lon, heading_deg));
                        result.gps.push(GpsSample {
                            t_sec,
                            lat,
                            lon,
                            speed_kmh,
                            heading_deg,
                            valid: true,
                        });
                        continue;
                    }
                }
            }

            // Void or malformed fix: hold last valid lat/lon/heading, always valid == false.
            let (lat, lon, heading_deg) = last_valid_fix.unwrap_or((0.0, 0.0, 0.0));
            result.gps.push(GpsSample {
                t_sec,
                lat,
                lon,
                speed_kmh: 0.0,
                heading_deg,
                valid: false,
            });
            continue;
        }

        if line.starts_with("$GSENSOR,") {
            let fields: Vec<&str> = line.split(',').collect();
            if fields.len() < 5 {
                continue;
            }
            let (Ok(x), Ok(y), Ok(z), Ok(ms)) = (
                fields[1].trim().parse::<f64>(),
                fields[2].trim().parse::<f64>(),
                fields[3].trim().parse::<f64>(),
                strip_checksum(fields[4].trim()).parse::<f64>(),
            ) else {
                continue;
            };
            if !x.is_finite() || !y.is_finite() || !z.is_finite() || !ms.is_finite() {
                continue;
            }
            let t_rel = match first_gsensor_ms {
                None => {
                    first_gsensor_ms = Some(ms);
                    0.0
                }
                Some(first) => ((ms - first) / 1000.0).max(0.0),
            };
            result.gsensor_raw.push((t_rel, x, y, z));
        }
    }

    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_gpx_parser_survives_trailing_binary_and_dropped_seconds() {
        let mut bytes: Vec<u8> = Vec::new();
        bytes.extend_from_slice(b"$GPSCAMTIME 20261228222418\r\n");
        bytes.extend_from_slice(
            b"$GPRMC,152751.000,A,0608.92298,S,10641.57486,E,10.00,177.44,281226,,,A,V*12\r\n",
        );
        bytes.extend_from_slice(
            b"$GPRMC,152755.000,A,0608.92299,S,10641.57470,E,20.00,177.44,281226,,,A,V*1D\r\n",
        );
        bytes.extend_from_slice(b"$GSENSOR,-1076,58,-612,1798496658000\r\n");
        bytes.extend_from_slice(b"$GSENSOR,-1070,64,-592,1798496658500\r\n");
        bytes.extend_from_slice(&[0xFF, 0xFE, 0x00, 0x80, b'\n']);

        let parsed = parse_gpx_bytes(&bytes);
        assert_eq!(parsed.cam_time_prefix.as_deref(), Some("20261228222418"));
        assert_eq!(parsed.gps.len(), 2, "expected 2 GPS samples");
        assert!((parsed.gps[0].t_sec - 0.0).abs() < 1e-6);
        assert!((parsed.gps[1].t_sec - 4.0).abs() < 1e-6);
        assert!(parsed.gps[0].valid);
        assert!(parsed.gps[0].lat < -6.14, "lat={}", parsed.gps[0].lat);
        assert!(parsed.gps[0].lon > 106.69, "lon={}", parsed.gps[0].lon);
        assert!((parsed.gps[0].speed_kmh - 18.52).abs() < 0.05);
        assert!((parsed.gps[1].speed_kmh - 37.04).abs() < 0.05);

        assert_eq!(parsed.gsensor_raw.len(), 2, "expected 2 gsensor samples");
        assert!((parsed.gsensor_raw[0].0 - 0.0).abs() < 1e-6);
        assert!((parsed.gsensor_raw[1].0 - 0.5).abs() < 1e-6);
        assert_eq!(parsed.gsensor_raw[0].1, -1076.0);
        assert_eq!(parsed.gsensor_raw[1].3, -592.0);
    }

    #[test]
    fn test_void_gps_preserves_last_fix_and_never_emits_zero_zero() {
        let mut bytes: Vec<u8> = Vec::new();
        // Leading void before any valid fix must have valid == false
        bytes.extend_from_slice(b"$GPRMC,150445.000,V,,,,,,,,,,N,V*20\r\n");
        bytes.extend_from_slice(
            b"$GPRMC,150446.000,A,0608.92298,S,10641.57486,E,12.00,90.00,281226,,,A,V*10\r\n",
        );
        bytes.extend_from_slice(b"$GPRMC,150447.888,V,,,,,,,,,,N,V*22\r\n");

        let parsed = parse_gpx_bytes(&bytes);
        assert_eq!(parsed.gps.len(), 3);

        // First void has no prior fix: must be invalid (never valid at 0,0)
        assert!(!parsed.gps[0].valid);

        // Second is valid
        assert!(parsed.gps[1].valid);
        let last_lat = parsed.gps[1].lat;
        let last_lon = parsed.gps[1].lon;
        assert!(last_lat < -6.14 && last_lon > 106.69);

        // Third is void: must stay invalid AND preserve last valid lat/lon
        assert!(!parsed.gps[2].valid);
        assert!((parsed.gps[2].lat - last_lat).abs() < 1e-9);
        assert!((parsed.gps[2].lon - last_lon).abs() < 1e-9);
    }

    #[test]
    fn test_parse_nmea_coord_rejects_out_of_range_values() {
        assert!(parse_nmea_coord("9100.0000", "N", 2, 90.0).is_none());
        assert!(parse_nmea_coord("18100.0000", "E", 3, 180.0).is_none());
        assert!(parse_nmea_coord("0660.0000", "S", 2, 90.0).is_none());
        assert!(parse_nmea_coord("0608.92298", "S", 2, 90.0).is_some());
        assert!(parse_nmea_coord("10641.57486", "E", 3, 180.0).is_some());
    }
}
