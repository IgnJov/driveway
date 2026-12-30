use std::fs::File;
use std::io::Read;
use std::path::Path;

const HEAD_READ_LIMIT: usize = 64 * 1024;

/// Reads the duration (in seconds) from an MP4 file's `moov/mvhd` box (v0 or v1)
/// within the first 64 KB. Returns `None` if unreadable or not found.
pub fn read_mp4_duration_sec(path: &Path) -> Option<f64> {
    let mut file = File::open(path).ok()?;
    let mut buf = vec![0u8; HEAD_READ_LIMIT];
    let mut filled = 0usize;
    while filled < HEAD_READ_LIMIT {
        match file.read(&mut buf[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(_) => return None,
        }
    }
    buf.truncate(filled);
    parse_mp4_duration_bytes(&buf)
}

fn parse_box_header(buf: &[u8], pos: usize) -> Option<([u8; 4], usize, usize)> {
    if pos + 8 > buf.len() {
        return None;
    }
    let size32 = u32::from_be_bytes([buf[pos], buf[pos + 1], buf[pos + 2], buf[pos + 3]]) as u64;
    let fourcc = [buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]];

    let (box_size, header_len) = if size32 == 1 {
        if pos + 16 > buf.len() {
            return None;
        }
        let ext = u64::from_be_bytes([
            buf[pos + 8],
            buf[pos + 9],
            buf[pos + 10],
            buf[pos + 11],
            buf[pos + 12],
            buf[pos + 13],
            buf[pos + 14],
            buf[pos + 15],
        ]);
        (ext, 16usize)
    } else if size32 == 0 {
        ((buf.len() - pos) as u64, 8usize)
    } else {
        (size32, 8usize)
    };

    if box_size < header_len as u64 {
        return None;
    }

    let content_start = pos + header_len;
    let end = pos
        .checked_add(box_size as usize)
        .unwrap_or(buf.len())
        .min(buf.len());
    Some((fourcc, content_start, end))
}

fn parse_mvhd(buf: &[u8], start: usize, end: usize) -> Option<f64> {
    if start >= end {
        return None;
    }
    let version = buf[start];
    let (timescale, duration) = match version {
        0 => {
            if start + 20 > end {
                return None;
            }
            let ts = u32::from_be_bytes([
                buf[start + 12],
                buf[start + 13],
                buf[start + 14],
                buf[start + 15],
            ]);
            let dur = u32::from_be_bytes([
                buf[start + 16],
                buf[start + 17],
                buf[start + 18],
                buf[start + 19],
            ]) as u64;
            (ts, dur)
        }
        1 => {
            if start + 32 > end {
                return None;
            }
            let ts = u32::from_be_bytes([
                buf[start + 20],
                buf[start + 21],
                buf[start + 22],
                buf[start + 23],
            ]);
            let dur = u64::from_be_bytes([
                buf[start + 24],
                buf[start + 25],
                buf[start + 26],
                buf[start + 27],
                buf[start + 28],
                buf[start + 29],
                buf[start + 30],
                buf[start + 31],
            ]);
            (ts, dur)
        }
        _ => return None,
    };

    if timescale == 0 || duration == 0 {
        return None;
    }
    let secs = duration as f64 / timescale as f64;
    if !secs.is_finite() || secs > 86_400.0 {
        return None;
    }
    Some(secs)
}

fn parse_mp4_duration_bytes(buf: &[u8]) -> Option<f64> {
    let mut pos = 0usize;
    while pos + 8 <= buf.len() {
        let (fourcc, content_start, end) = parse_box_header(buf, pos)?;
        if &fourcc == b"moov" {
            let mut inner = content_start;
            while inner + 8 <= end {
                let (child_fourcc, child_start, child_end) = parse_box_header(buf, inner)?;
                if &child_fourcc == b"mvhd" {
                    return parse_mvhd(buf, child_start, child_end);
                }
                if child_end <= inner {
                    break;
                }
                inner = child_end;
            }
        }
        if end <= pos {
            break;
        }
        pos = end;
    }
    None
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

    #[test]
    fn test_parses_mvhd_v0_duration() {
        let ftyp = make_box(b"ftyp", b"isom\x00\x00\x02\x00isom");

        let mut mvhd_payload = vec![0u8; 100];
        // v0: version(1) + flags(3) + ctime(4) + mtime(4) + timescale(4) + duration(4)
        mvhd_payload[0] = 0; // version 0
        mvhd_payload[12..16].copy_from_slice(&1000u32.to_be_bytes());
        mvhd_payload[16..20].copy_from_slice(&59840u32.to_be_bytes());
        let mvhd = make_box(b"mvhd", &mvhd_payload);
        let moov = make_box(b"moov", &mvhd);

        let mut data = Vec::new();
        data.extend_from_slice(&ftyp);
        data.extend_from_slice(&moov);

        let tmp_path = std::env::temp_dir().join(format!(
            "ddpai_test_mvhd_v0_{}.mp4",
            uuid::Uuid::new_v4()
        ));
        {
            let mut f = std::fs::File::create(&tmp_path).expect("create temp mp4");
            f.write_all(&data).expect("write temp mp4");
        }

        let dur = read_mp4_duration_sec(&tmp_path);
        let _ = std::fs::remove_file(&tmp_path);

        let dur = dur.expect("expected Some(duration)");
        assert!((dur - 59.84).abs() < 0.01, "expected ~59.84, got {dur}");
    }

    #[test]
    fn test_parses_mvhd_v1_duration() {
        let ftyp = make_box(b"ftyp", b"isom\x00\x00\x02\x00isom");

        let mut mvhd_payload = vec![0u8; 112];
        // v1: version(1) + flags(3) + ctime(8) + mtime(8) + timescale(4) + duration(8)
        mvhd_payload[0] = 1; // version 1
        mvhd_payload[20..24].copy_from_slice(&90000u32.to_be_bytes());
        mvhd_payload[24..32].copy_from_slice(&5_400_000u64.to_be_bytes());
        let mvhd = make_box(b"mvhd", &mvhd_payload);
        let moov = make_box(b"moov", &mvhd);

        let mut data = Vec::new();
        data.extend_from_slice(&ftyp);
        data.extend_from_slice(&moov);

        let dur = parse_mp4_duration_bytes(&data).expect("expected Some(duration)");
        assert!((dur - 60.0).abs() < 0.001, "expected ~60.0, got {dur}");
    }

    #[test]
    fn test_rejects_unreasonable_mvhd_v1_duration() {
        let ftyp = make_box(b"ftyp", b"isom\x00\x00\x02\x00isom");
        let mut mvhd_payload = vec![0u8; 112];
        mvhd_payload[0] = 1;
        mvhd_payload[20..24].copy_from_slice(&1u32.to_be_bytes());
        mvhd_payload[24..32].copy_from_slice(&u64::MAX.to_be_bytes());
        let moov = make_box(b"moov", &make_box(b"mvhd", &mvhd_payload));
        let mut data = Vec::new();
        data.extend_from_slice(&ftyp);
        data.extend_from_slice(&moov);
        assert!(parse_mp4_duration_bytes(&data).is_none());
    }
}
