# Incident & Clip Exporter (MP4 + GPX) Design

**Date:** 2026-12-30  
**Scope:** Phase 1 of DriveWay roadmap — one-click seamless MP4 clip range export (`front`, `rear`, or `pip` Front+Rear overlay) across 1-minute clip boundaries, plus GPX 1.1 route export.

## Intent
Let users save evidence or memorable moments directly from the Timeline or Dashboard incident rows before DDPAI loop-recording overwrites the SD card.

## Architecture & Constraints
- **Zero new dependencies:** Reuses `resolve_ffmpeg_path()` from `src-tauri/src/media_server.rs` and `save()` from `@tauri-apps/plugin-dialog`.
- **Universal playback:** H.264 `yuv420p` (`libx264 -preset veryfast -crf 21`) with `-movflags +faststart`.
- **Trust boundaries:** Finite range validation, `0 <= start < end`, max `300s` per export, `.mp4` / `.gpx` extension check, existing parent directory check, and verified input clip paths inside `dcim_root`.
- **Windows UX:** `CREATE_NO_WINDOW` flag on FFmpeg child process so no console window flashes.
- **No silent audio failure:** Multi-slice `front` export attempts audio concat first and falls back cleanly to video-only if a clip lacks audio.
