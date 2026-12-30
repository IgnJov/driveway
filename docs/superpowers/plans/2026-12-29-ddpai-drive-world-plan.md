# DDPAI Drive World Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. This plan is structured into **3 waves** (Wave 0 contract + Milestone 0 gate -> Wave 1 four disjoint parallel swarm tracks -> Wave 2 integration) so parallel swarm workers never edit overlapping files.

**Goal:** Build a Windows-first Rust/Tauri v2 desktop app that opens a DDPAI dashcam SD card (`D:\DCIM`) zero-copy, plays dual-channel front/rear HEVC clips as seamless continuous trips in a Footage-First configurable layout, and syncs playback to an Overcooked-style Three.js 3D diorama built from corridor-streamed OpenStreetMap geometry and GPS + `$GSENSOR` telemetry.

**Architecture:** Tauri v2 desktop shell with a Rust backend (`SdIndexer`, loopback `MediaServer` with HTTP 206 byte-ranges, `OsmCacheService` with permanent 750 m cell disk cache, `SettingsStore`) paired with an Edge WebView2 React/TypeScript frontend (`DualPlayerEngine` using double-buffered `<video>` elements backed by Windows MediaFoundation HEVC, plus `OvercookedScene` in Three.js WebGL2). Wave 0 locks identical Rust/TS IPC structs and proves real `D:\DCIM` HEVC playback before four independent Wave 1 tracks implement the Rust indexer, Rust HTTP/OSM/settings services, React player/layout shell, and Three.js 3D diorama in parallel.

**Tech Stack:** Rust (`tauri` v2, `axum`, `tokio`, `tar`, `rayon`, `reqwest`, `serde`, `serde_json`, `uuid`), TypeScript + React 18 + Vite + Tailwind CSS + Three.js + Vitest, Windows Edge WebView2 + `Microsoft.HEVCVideoExtensionFirstParty`.

**Spec:** [2026-12-29-ddpai-overcooked-viewer-design.md](file:///C:/Users/jovan/.gemini/antigravity/brain/a2a81ee9-198c-441e-b632-3a81d99ea12d/2026-12-29-ddpai-overcooked-viewer-design.md) (copied into `docs/superpowers/specs/` in Task 1).

---

## Global Constraints

- **Target workspace:** `C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world` (Windows 10/11, Visual Studio Community + `Microsoft.HEVCVideoExtensionFirstParty` + Edge WebView2 installed).
- **Zero-copy SD read:** Never copy or transcode MP4s from `D:\DCIM`; stream directly via loopback HTTP `206 Partial Content`.
- **Loopback media security:** Local HTTP server MUST bind strictly to `127.0.0.1`, require a per-launch random UUID token in the URL path, and canonicalize file paths to stay strictly within the active `DCIM` root.
- **Footage-First default:** Default layout is `footage` at `68%` video / `32%` 3D map (draggable `40%–82%`), with switchable `cinema` (full footage + corner 3D mini-map) and `map` (Map-First Hub) presets.
- **Dual HEVC speed budget:** Front (~19.6 Mbps) + Rear (~8.4 Mbps) stay synced up to `2x` (soft-correct Rear drift `> 0.15s`); at `4x`/`8x`, auto-pause Rear PiP and mute audio so Front playback never drops frames.
- **Mount-angle-independent car physics:** Brake-dive and turn-roll come from GPS `dv/dt` and `v * dθ/dt`; bump bounce & comic `!` alerts come from `| ||a(t)|| - median(||a||) | / median(||a||) > 0.35`.
- **Corridor-streamed OSM + offline resilience:** Fetch Overpass only for 750 m × 750 m grid cells around the active car (max 1 concurrent request, 5 s connect / 15 s read timeout, permanent disk cache under `%LOCALAPPDATA%\ddpai-drive-world\osm-cache\`). World Overview renders a lightweight regional board (no full city 3D buildings). Offline/timeout falls back seamlessly to procedural stylized blocks + GPS ribbon.
- **Timezones & clock drift:** Never align video and GPS by comparing raw camera RTC against GPS UTC; match `.gpx` to `.mp4` by exact `YYYYMMDDHHMMSS` prefix (fallback `±3s` of `$GPSCAMTIME`) and compute intra-clip `t_rel` from `$GPRMC` UTC deltas and `$GSENSOR` `cam_local_epoch_ms` deltas.
- **PowerShell 5.1 shell:** Commands in verification steps must work in Windows PowerShell 5.1 (`;` instead of `&&`).

## Review Focus

1. **Corrupt trailing non-UTF8 / FAT padding bytes & dropped `$GPRMC` seconds in `.gpx`:** Parser must read raw bytes line-by-line, skip garbage lines, and compute `t_rel` from UTC deltas rather than array index — pinned by `test_gpx_parser_survives_trailing_binary_and_dropped_seconds` (Task 2).
2. **Void (`V`) GPS fixes & zero-fix parking clips:** Indexer and 3D scene must hold last valid coordinate (or flag `has_gps = false`) and never jump the car to `(0, 0)` — pinned by `test_void_gps_preserves_last_fix_and_never_emits_zero_zero` (Task 2) and `test_car_physics_holds_position_on_gps_loss` (Task 5).
3. **Path traversal, invalid session token, or unplugged SD card on loopback `MediaServer`:** Server must return `403` for bad token/traversal and `404`/`503` for missing/unplugged SD paths without panicking — pinned by `test_media_server_rejects_traversal_and_bad_token_and_missing_file` (Task 3).
4. **Seeking directly across 60 s clip boundaries & toggling `4x`/`8x` with Rear PiP active:** `DualPlayerEngine` must resolve exact target clip + intra-clip offset, preload next clip at `remaining <= 4.0s`, swap at `< 0.08s`, and auto-pause Rear at `>= 4x` — pinned by `test_dual_player_pauses_rear_at_4x_and_seeks_across_clips` (Task 4).
5. **Overpass API timeout/offline in dense Jakarta corridors:** `OsmCacheService` must return an explicit `offline_fallback: true` tile state after timeout without blocking UI, and `osmDioramaBuilder` must populate stylized procedural fallback buildings around the GPS corridor — pinned by `test_osm_cache_returns_offline_fallback_on_timeout` (Task 3) and `test_diorama_renders_procedural_fallback_when_cell_empty` (Task 5).

---

## File Structure & Swarm Ownership Map

| Wave | Task / Swarm Role | Exclusive File Ownership |
|---|---|---|
| **Wave 0** | Task 1 (`bootstrap`) | `package.json`, `vite.config.ts`, `tsconfig.json`, `tailwind.config.js`, `index.html`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src-tauri/build.rs`, `src-tauri/src/models.rs`, `src/types/ipc.ts`, `docs/superpowers/specs/*`, `docs/superpowers/plans/*` |
| **Wave 1** | Task 2 (`rust-indexer`) | `src-tauri/src/mp4_duration.rs`, `src-tauri/src/gps_parser.rs`, `src-tauri/src/indexer.rs` |
| **Wave 1** | Task 3 (`rust-services`) | `src-tauri/src/media_server.rs`, `src-tauri/src/osm_cache.rs`, `src-tauri/src/settings.rs` |
| **Wave 1** | Task 4 (`ui-player`) | `src/player/tripClock.ts`, `src/player/DualPlayerEngine.ts`, `src/hooks/useKeyboardShortcuts.ts`, `src/components/HeaderBar.tsx`, `src/components/VideoStage.tsx`, `src/components/TimelineBar.tsx`, `src/components/TripsDrawer.tsx`, `src/components/ConfigurePopover.tsx` (+ `*.test.ts`) |
| **Wave 1** | Task 5 (`scene-3d`) | `src/scene/projection.ts`, `src/scene/carPhysics.ts`, `src/scene/overcookedCar.ts`, `src/scene/osmDioramaBuilder.ts`, `src/scene/lightingAndTiltShift.ts`, `src/scene/pinsAndSignposts.ts`, `src/scene/OvercookedViewport.tsx` (+ `*.test.ts`) |
| **Wave 2** | Task 6 (`integrator`) | `src-tauri/src/lib.rs`, `src-tauri/src/main.rs`, `src/api/tauriClient.ts`, `src/App.tsx`, `src/main.tsx`, `src/index.css` |

---

## Wave 0: Bootstrap, Shared Contracts & Milestone 0 HEVC Gate

### Task 1: Toolchain Setup, Tauri v2 Scaffold, Shared Contracts & Milestone 0 HEVC Verification

**Files:**
- Create: `C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world\` (full Tauri v2 + Vite + React + TS + Tailwind + Three.js + Vitest scaffold)
- Create: `src-tauri/src/models.rs`
- Create: `src/types/ipc.ts`
- Create: `docs/superpowers/specs/2026-12-29-ddpai-overcooked-viewer-design.md` (copy from artifact)
- Create: `docs/superpowers/plans/2026-12-29-ddpai-drive-world-plan.md` (copy from artifact)
- Create: `src-tauri/src/lib.rs` (minimal Milestone 0 spike entry serving 2 real `D:\DCIM` MP4s over loopback Range HTTP)
- Create: `src/App.tsx` (minimal Milestone 0 double-buffered HEVC playback check UI)

**Interfaces:**
- Produces (frozen for all Wave 1 workers):
  - Rust structs in `src-tauri/src/models.rs` (all `#[derive(Debug, Clone, Serialize, Deserialize)]` with `#[serde(rename_all = "camelCase")]`):
    - `DriveCatalog { dcim_root: String, media_base_url: String, media_token: String, trips: Vec<TripSummary>, total_clips: usize }`
    - `TripSummary { id: String, index: usize, start_local_iso: String, end_local_iso: String, duration_sec: f64, distance_km: f64, max_speed_kmh: f64, clip_count: usize, has_gps: bool, overview_path: Vec<[f64; 3]> }` (`[lat, lon, speedKmh]` downsampled <= 200 pts)
    - `TripDetail { summary: TripSummary, clips: Vec<ClipEntry>, gps_samples: Vec<GpsSample>, gsensor_samples: Vec<GsensorSample>, median_gravity: f64, event_pins: Vec<EventPin> }`
    - `ClipEntry { id: String, front_rel_path: String, rear_rel_path: Option<String>, start_local_iso: String, trip_offset_sec: f64, duration_sec: f64, has_gps: bool }`
    - `GpsSample { t_sec: f64, lat: f64, lon: f64, speed_kmh: f64, heading_deg: f64, valid: bool }`
    - `GsensorSample { t_sec: f64, x: f64, y: f64, z: f64, norm_delta_g: f64 }`
    - `EventPin { id: String, t_sec: f64, lat: Option<f64>, lon: Option<f64>, front_photo_rel_path: Option<String>, rear_photo_rel_path: Option<String>, label: String }`
    - `OsmCellKey { cell_x: i32, cell_y: i32 }` (750 m grid cell indices in local/WebMercator or fixed deg step `0.00675°` lat × `0.00675°` lon)
    - `OsmCellData { cell_x: i32, cell_y: i32, offline_fallback: bool, buildings: Vec<OsmBuilding>, roads: Vec<OsmRoad>, waters: Vec<Vec<[f64; 2]>>, parks: Vec<Vec<[f64; 2]>> }`
    - `OsmBuilding { footprint: Vec<[f64; 2]>, height_m: f32, palette_idx: u8 }`
    - `OsmRoad { points: Vec<[f64; 2]>, name: Option<String>, class: String, width_m: f32 }`
    - `AppSettings { layout: String, split_pct: u8, pip_pos: String, car_style: String, lighting_mood: String, camera_mode: String, tilt_shift_enabled: bool, bump_threshold_g: f64, last_dcim_root: Option<String> }`
  - TypeScript mirror interfaces in `src/types/ipc.ts` matching every camelCase JSON field verbatim, plus `TauriApi` interface for IPC commands:
    - `detect_dcim_drives() -> Promise<string[]>`
    - `load_dcim_catalog(dcimRoot: string) -> Promise<DriveCatalog>`
    - `get_trip_detail(tripId: string) -> Promise<TripDetail>`
    - `get_osm_cell(cellX: number, cellY: number) -> Promise<OsmCellData>`
    - `load_settings() -> Promise<AppSettings>`
    - `save_settings(settings: AppSettings) -> Promise<void>`

- [ ] **Step 1: Install Rust toolchain if `cargo` is missing**

Run:
```powershell
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
  winget install --id Rustlang.Rustup -e --accept-package-agreements --accept-source-agreements
}
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
rustc --version; cargo --version
```
Expected: `rustc 1.8x+` and `cargo 1.8x+` printed cleanly.

- [ ] **Step 2: Initialize git repo and scaffold Tauri v2 + Vite + React + Tailwind + Three.js + Vitest**

Create `C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world`, run `git init`, add `.gitignore` (`node_modules/`, `dist/`, `src-tauri/target/`), copy spec and plan into `docs/superpowers/specs/` and `docs/superpowers/plans/`.
Install npm deps: `react`, `react-dom`, `three`, `@tauri-apps/api`, `@tauri-apps/plugin-dialog`, and devDeps: `vite`, `@vitejs/plugin-react`, `typescript`, `@types/react`, `@types/react-dom`, `@types/three`, `tailwindcss`, `postcss`, `autoprefixer`, `vitest`, `@testing-library/react`, `jsdom`, `@tauri-apps/cli`.
Configure `src-tauri/Cargo.toml` with: `tauri = "2"`, `tauri-plugin-dialog = "2"`, `axum = "0.7"`, `tokio = { version = "1", features = ["full"] }`, `tower-http = { version = "0.5", features = ["cors"] }`, `tar = "0.4"`, `rayon = "1.10"`, `reqwest = { version = "0.12", features = ["json", "rustls-tls"], default-features = false }`, `serde = { version = "1", features = ["derive"] }`, `serde_json = "1"`, `uuid = { version = "1", features = ["v4"] }`, `chrono = "0.4"`, `dirs = "5"`.

- [ ] **Step 3: Write `src-tauri/src/models.rs`, empty Wave 1 Rust module stubs, and `src/types/ipc.ts` + contract serialization test**

Write all structs listed in **Interfaces -> Produces** above with `Default` impl on `AppSettings` (`layout: "footage"`, `split_pct: 68`, `pip_pos: "tr"`, `car_style: "van"`, `lighting_mood: "auto"`, `camera_mode: "isometric"`, `tilt_shift_enabled: true`, `bump_threshold_g: 0.35`, `last_dcim_root: None`).
Create empty stub files (`src-tauri/src/mp4_duration.rs`, `gps_parser.rs`, `indexer.rs`, `media_server.rs`, `osm_cache.rs`, `settings.rs`) and declare `pub mod` for all six in `src-tauri/src/lib.rs` so Wave 1 Rust swarm workers can run `cargo test` with zero edits to `lib.rs` and zero merge conflicts.
Add Rust unit test `test_models_serialize_camel_case` asserting `AppSettings::default()` serializes `"splitPct":68` and `"tiltShiftEnabled":true`.

- [ ] **Step 4: Verify compilation and contract tests**

Run:
```powershell
cd C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world
npm run build; cargo test --manifest-path src-tauri/Cargo.toml test_models_serialize_camel_case
```
Expected: Vite build succeeds, `test_models_serialize_camel_case ... ok`.

- [ ] **Step 5: Execute Milestone 0 HEVC Playback Gate on real `D:\DCIM` clips**

Add a minimal temporary loopback Range handler in `src-tauri/src/lib.rs` serving the first two consecutive front clips from `D:\DCIM\200video\front\` and a 40-line `src/App.tsx` that mounts two `<video>` elements, starts playback on clip 1 at `t = 55s`, preloads clip 2, measures transition gap in ms, and logs `videoWidth`, `videoHeight`, `readyState`, and handoff gap ms.
Run `npx tauri dev` briefly and verify:
- `videoWidth > 0 && videoHeight > 0` (confirms Edge WebView2 hardware-decodes DDPAI `hvc1` HEVC)
- Clip 1 -> Clip 2 transition succeeds with visible frame and handoff latency `< 120 ms` (or note actual ms).
**HARD STOP GATE:** If `video.error` fires or `videoWidth === 0`, STOP immediately and ask the user whether to adopt FFmpeg H.264 live transcode or embedded `libmpv` before launching Wave 1.

- [ ] **Step 6: Commit Wave 0 baseline**

```powershell
git add -A
git commit -m "chore: scaffold Tauri v2 app, frozen IPC contracts, and pass Milestone 0 HEVC gate"
```

---

## Wave 1: Four Disjoint Parallel Swarm Tracks

> **Swarm Note:** Tasks 2, 3, 4, and 5 share ZERO mutable files and consume ONLY `src-tauri/src/models.rs` and `src/types/ipc.ts` frozen in Task 1. Spawn them concurrently in `workspace: "share"` (or directly on separate files if running sequential/non-overlapping).

### Task 2: Rust DDPAI SD Indexer, MP4 `moov` Duration & Tar/NMEA/`$GSENSOR` Parser

**Files:**
- Create: `src-tauri/src/mp4_duration.rs`
- Create: `src-tauri/src/gps_parser.rs`
- Create: `src-tauri/src/indexer.rs`

**Interfaces:**
- Consumes: `crate::models::{DriveCatalog, TripSummary, TripDetail, ClipEntry, GpsSample, GsensorSample, EventPin}`
- Produces:
  - `mp4_duration::read_mp4_duration_sec(path: &Path) -> Option<f64>`
  - `gps_parser::parse_gpx_bytes(bytes: &[u8]) -> ParsedGpx` where `ParsedGpx { cam_time_prefix: Option<String>, gps: Vec<GpsSample>, gsensor_raw: Vec<(f64, f64, f64, f64)> }` (`(t_rel, x, y, z)`)
  - `indexer::detect_ddpai_drives() -> Vec<String>` (scans Windows drive letters `A:`–`Z:` for `<drive>:\DCIM\200video\front`)
  - `indexer::index_dcim(dcim_root: &Path, media_base_url: &str, media_token: &str) -> Result<(DriveCatalog, HashMap<String, TripDetail>), String>`

- [ ] **Step 1: Write failing unit tests for `mp4_duration.rs` and `gps_parser.rs`**

In `mp4_duration.rs` `#[cfg(test)]`:
- `test_parses_mvhd_v0_duration`: construct synthetic minimal `ftyp` + `moov` + `mvhd` v0 box (timescale `1000`, duration `59840`) -> asserts `(read_mp4_duration_sec(...) - 59.84).abs() < 0.01`.

In `gps_parser.rs` `#[cfg(test)]`:
- `test_gpx_parser_survives_trailing_binary_and_dropped_seconds`: byte slice containing `$GPSCAMTIME 20261228222418`, `$GPRMC,152751.000,A,0608.92298,S,10641.57486,E,10.00,177.44,281226,,,A,V*12`, a 4-second jump `$GPRMC,152755.000,A,0608.92299,S,10641.57470,E,20.00,177.44,281226,,,A,V*1D`, `$GSENSOR,-1076,58,-612,1798496658000`, `$GSENSOR,-1070,64,-592,1798496658500`, followed by invalid non-UTF8 bytes `[0xFF, 0xFE, 0x00, 0x80, b'\n']` -> asserts 2 GPS points at `t_sec == 0.0` and `t_sec == 4.0`, `lat < -6.14`, `lon > 106.69`, `speed_kmh ≈ 18.52` and `37.04`, and 2 `$GSENSOR` rows at `t_rel == 0.0` and `0.5`.
- `test_void_gps_preserves_last_fix_and_never_emits_zero_zero`: feed valid `$GPRMC` followed by `$GPRMC,150447.888,V,,,,,,,,,,N,V*22` -> asserts void sample has `valid == false` and carries last valid `(lat, lon)` (or is marked invalid with `lat == 0.0` ONLY when no prior fix exists, never `valid == true` at `(0,0)`).

- [ ] **Step 2: Run tests to verify failure**

Run: `cargo test --manifest-path src-tauri/Cargo.toml mp4_duration gps_parser`
Expected: FAIL (unimplemented).

- [ ] **Step 3: Implement `mp4_duration.rs` and `gps_parser.rs`**

- `mp4_duration.rs`: Read first 64 KB of MP4 file, walk top-level MP4 boxes (`size`, `fourcc`) to locate `moov`, descend into `mvhd`, decode v0 (u32 timescale/duration) or v1 (u32 timescale, u64 duration), return `Some(duration as f64 / timescale as f64)`.
- `gps_parser.rs`: Split raw `&[u8]` on `b'\n'`, ignore lines not starting with `b'$'`, convert lossily (`String::from_utf8_lossy`), parse `$GPSCAMTIME`, `$GPRMC` (DDMM.MMMM -> signed decimal degrees, knots * `1.852` -> km/h, UTC HHMMSS.sss delta handling midnight rollover `+86400`), and `$GSENSOR,x,y,z,ms`.

- [ ] **Step 4: Write failing unit tests for `indexer.rs`**

In `indexer.rs` `#[cfg(test)]`:
- `test_trip_grouping_300s_gap_and_prefix_tolerance_and_photo_dedup`: build temp dir mimicking `DCIM/200video/front`, `rear`, `203gps`, `203gps/tar/batch.git` (real tar archive containing a `.gpx` skewed by `+2s` from its MP4 prefix), and `201photo/front/G_..._015_0005_L.jpg` + `201photo/rear/U_..._016_0005_L.jpg` -> asserts:
  - 2 trips split across a 305 s gap, single trip across a 10 s gap
  - skewed `+2s` `.gpx` inside `.git` tar matches its clip
  - `G_` and `U_` photos within 2 s deduplicate into 1 `EventPin` with both `front_photo_rel_path` and `rear_photo_rel_path` populated
  - `median_gravity` computed accurately and `norm_delta_g` populated on every `GsensorSample`
  - `overview_path` downsampled to `<= 200` valid GPS points.

- [ ] **Step 5: Implement `indexer.rs`**

Implement `detect_ddpai_drives` and `index_dcim`:
1. Scan `200video/front/*.mp4` and pair `200video/rear/*_A.mp4` by `YYYYMMDDHHMMSS` prefix.
2. Read durations in parallel (`rayon`) via `read_mp4_duration_sec` with filename `_DDDD` fallback.
3. Read loose `203gps/*.gpx` AND unpack `203gps/tar/*.git` archives via `tar::Archive` in memory, matching each `.gpx` to its clip by exact prefix first, then nearest clip within `±3s` of `$GPSCAMTIME`.
4. Group clips into trips (`gap > 300.0`), compute cumulative `trip_offset_sec`, stitch `GpsSample` and `GsensorSample` across clips (computing per-trip `median_gravity` and `norm_delta_g = (norm - median).abs() / median`), attach deduplicated `201photo` `EventPin`s with interpolated `(lat, lon)`.
5. Add an `#[ignore]` integration test `test_index_real_d_dcim` that indexes `D:\DCIM` when mounted and asserts `trips.len() >= 1 && total_clips >= 1`.

- [ ] **Step 6: Run tests (including real `D:\DCIM` smoke test) and commit**

Run:
```powershell
cargo test --manifest-path src-tauri/Cargo.toml indexer
cargo test --manifest-path src-tauri/Cargo.toml test_index_real_d_dcim -- --ignored --nocapture
```
Expected: All unit tests PASS; real `D:\DCIM` indexes 514 clips across ~10 trips in `< 3s`.
Commit: `git add src-tauri/src/mp4_duration.rs src-tauri/src/gps_parser.rs src-tauri/src/indexer.rs; git commit -m "feat(rust): add DDPAI SD indexer, MP4 moov parser, and tar/NMEA/GSENSOR parser"`

---

### Task 3: Rust Loopback Range Media Server, Overpass OSM Disk-Cache & Settings Store

**Files:**
- Create: `src-tauri/src/media_server.rs`
- Create: `src-tauri/src/osm_cache.rs`
- Create: `src-tauri/src/settings.rs`

**Interfaces:**
- Consumes: `crate::models::{OsmCellData, OsmBuilding, OsmRoad, AppSettings}`
- Produces:
  - `media_server::MediaServerHandle { pub base_url: String, pub token: String }`
  - `media_server::MediaServerHandle::set_dcim_root(&self, root: PathBuf)`
  - `media_server::start_media_server(initial_root: Option<PathBuf>) -> Result<MediaServerHandle, String>` (serves `GET /{token}/media/{*rel_path}` with HTTP `206 Partial Content`, `Accept-Ranges: bytes`, `Content-Range`, `Content-Type` for `.mp4` and `.jpg`)
  - `osm_cache::OsmCacheService::new(cache_dir: PathBuf) -> Self`
  - `osm_cache::OsmCacheService::get_cell(&self, cell_x: i32, cell_y: i32) -> OsmCellData` (async; checks disk cache -> rate-limited single-flight Overpass query with 5s connect / 15s read timeout -> persists JSON -> returns `offline_fallback: true` on error)
  - `osm_cache::lat_lon_to_cell(lat: f64, lon: f64) -> (i32, i32)` and `cell_bounds(cell_x: i32, cell_y: i32) -> (f64, f64, f64, f64)` using fixed `CELL_DEG = 0.00675` (~750 m)
  - `settings::load_settings(path: &Path) -> AppSettings`
  - `settings::save_settings(path: &Path, settings: &AppSettings) -> Result<(), String>`

- [ ] **Step 1: Write failing unit tests for `media_server.rs`, `osm_cache.rs`, and `settings.rs`**

- `media_server.rs`:
  - `test_media_server_serves_206_byte_range`: create temp file with 1024 bytes, request `Range: bytes=100-199` with valid token -> asserts status `206`, `Content-Range: bytes 100-199/1024`, body length `100`.
  - `test_media_server_rejects_traversal_and_bad_token_and_missing_file`: request wrong token -> `403`; request `../../Windows/win.ini` -> `403`; request missing file -> `404`.
- `osm_cache.rs`:
  - `test_osm_cache_disk_hit_skips_network`: pre-write cell JSON to temp cache dir, call `get_cell` with unreachable Overpass URL -> asserts `offline_fallback == false` and cached buildings returned.
  - `test_osm_cache_returns_offline_fallback_on_timeout`: point service at non-routable/closed local port with short timeout -> asserts returns `OsmCellData { offline_fallback: true, buildings: vec![], .. }` without panicking or hanging.
- `settings.rs`:
  - `test_settings_roundtrip_and_default_fallback`: missing file returns `AppSettings::default()` (`split_pct == 68`); save custom settings and reload matches verbatim.

- [ ] **Step 2: Run tests to verify failure**

Run: `cargo test --manifest-path src-tauri/Cargo.toml media_server osm_cache settings`
Expected: FAIL.

- [ ] **Step 3: Implement `media_server.rs`, `osm_cache.rs`, and `settings.rs`**

- `media_server.rs`: Bind `TcpListener::bind("127.0.0.1:0")`, store `Arc<RwLock<Option<PathBuf>>>` root + `Uuid::new_v4()` token. Canonicalize requested `dcim_root.join(rel_path)` and enforce `canonical.starts_with(&canonical_root)`. Stream requested byte range via `tokio::fs::File` + `SeekFrom::Start` + `take(len)` (never read entire 140 MB MP4 into RAM). Set permissive localhost CORS header (`Access-Control-Allow-Origin: *`) for WebView2 `<video>` access.
- `osm_cache.rs`: Use `tokio::sync::Semaphore::new(1)` to cap Overpass concurrency to 1, `reqwest::Client::builder().connect_timeout(5s).timeout(15s)`. Overpass QL fetches `way["building"]`, `way["highway"]["highway"!~"footway|path|steps"]`, `way["waterway"]`, `way["natural"="water"]`, `way["leisure"="park"]` inside `(south, west, north, east)` using `out body; >; out skel qt;`. Convert ways to simplified `[lat, lon]` rings/polylines, assign deterministic `height_m` (from `height`/`building:levels` or `8–18 m` deterministic hash) and `palette_idx` (`0..6`). Write atomically (`tmp` + rename) to `cell_{x}_{y}.json`. Never cache `offline_fallback: true` responses so reconnecting later fetches real OSM data.
- `settings.rs`: Read/write pretty JSON atomically; clamp `split_pct` to `40..=82` on load.

- [ ] **Step 4: Run tests and commit**

Run: `cargo test --manifest-path src-tauri/Cargo.toml media_server osm_cache settings`
Expected: All PASS.
Commit: `git add src-tauri/src/media_server.rs src-tauri/src/osm_cache.rs src-tauri/src/settings.rs; git commit -m "feat(rust): add loopback byte-range server, OSM disk cache, and settings store"`

---

### Task 4: React Footage-First AppShell, Double-Buffered `DualPlayerEngine`, Timeline & Configure UI

**Files:**
- Create: `src/player/tripClock.ts`
- Create: `src/player/tripClock.test.ts`
- Create: `src/player/DualPlayerEngine.ts`
- Create: `src/player/DualPlayerEngine.test.ts`
- Create: `src/hooks/useKeyboardShortcuts.ts`
- Create: `src/components/HeaderBar.tsx`
- Create: `src/components/VideoStage.tsx`
- Create: `src/components/TimelineBar.tsx`
- Create: `src/components/TripsDrawer.tsx`
- Create: `src/components/ConfigurePopover.tsx`

**Interfaces:**
- Consumes: `src/types/ipc.ts` (`DriveCatalog`, `TripDetail`, `ClipEntry`, `AppSettings`, `EventPin`)
- Produces:
  - `tripClock::resolveClipAtTime(clips: ClipEntry[], tripTimeSec: number) -> { clipIndex: number, clip: ClipEntry, localTimeSec: number, remainingSec: number } | null`
  - `DualPlayerEngine`: controller class managing `{ frontA, frontB, rearA, rearB }` `<video>` slots, exposing `loadTrip(detail, mediaBaseUrl, mediaToken)`, `play()`, `pause()`, `seek(tripTimeSec)`, `setSpeed(rate: 0.5 | 1 | 2 | 4 | 8)`, `setSwapped(swapped: boolean)`, `setRearEnabled(enabled: boolean)`, `getState() -> PlayerState`, `subscribe(fn)`
  - React components accepting typed props:
    - `HeaderBar` (Trips toggle, active trip label, Open Folder button, layout preset pills `footage | cinema | map`, `Configure ⚙` button)
    - `VideoStage` (hosts active Front + Rear double-buffered `<video>` slots, Rear PiP positioning `tr | tl | off`, Swap Front/Rear, live telemetry HUD pill, active clip badge, `Rear paused at 4x+` badge, SD disconnect banner, plus optional `cornerMapSlot` children for Cinema mode)
    - `TimelineBar` (Play/Pause, `0.5x/1x/2x/4x/8x`, seamless scrubber with subtle clip boundary ticks, clickable `EventPin` dots, WIB time + `Clip N / M` readout)
    - `TripsDrawer` (collapsible slide-over list of all trips with duration, distance, clip count, active highlight)
    - `ConfigurePopover` (split ratio slider `40–82%`, Rear PiP `tr | tl | off`, 3D camera `isometric | arcade | overview`, lighting `auto | day | sunset | night`, 3D car `van | suv | hatch`, tilt-shift toggle)
    - `useKeyboardShortcuts` (`Space`, `ArrowLeft`/`Right` ±5s, `Shift+ArrowLeft`/`Right` ±30s, `KeyS`, `KeyM`, `KeyO`, `Digit1`/`2`/`3`)

- [ ] **Step 1: Write failing unit tests for `tripClock.ts` and `DualPlayerEngine.ts`**

- `src/player/tripClock.test.ts`:
  - `test_resolve_clip_at_time_across_boundaries`: 3 clips of durations `60.0, 59.5, 30.0` -> `t=0` -> clip 0 `local=0`; `t=60.0` -> clip 1 `local=0`; `t=125.0` -> clip 2 `local=5.5`; `t=999` clamps to clip 2 end.
- `src/player/DualPlayerEngine.test.ts` (using lightweight mock `<video>` element factory):
  - `test_dual_player_preloads_next_clip_within_4s_and_swaps_on_ended`: advance active front clip to `remaining = 3.5s` -> asserts standby video `src` set to clip 1 URL and `load()` called; trigger `ended` -> asserts active slot flipped and `play()` called on clip 1.
  - `test_dual_player_pauses_rear_at_4x_and_seeks_across_clips`: set speed `4` -> asserts rear video paused, `rearPausedForSpeed === true`, front `muted === true`; call `seek(125.0)` -> asserts active clip switches to clip 2 at `currentTime = 5.5`.
  - `test_dual_player_corrects_rear_drift_over_150ms`: at `1x`, simulate rear drifting `0.25s` behind front -> asserts rear `currentTime` resynced to front's time.

- [ ] **Step 2: Run tests to verify failure**

Run: `npx vitest run src/player/`
Expected: FAIL.

- [ ] **Step 3: Implement `tripClock.ts` and `DualPlayerEngine.ts`**

Implement double-buffered swap (`frontA`/`frontB`, `rearA`/`rearB`) with `4.0s` lookahead preload, `< 0.08s` or `ended` atomic slot swap, `> 0.15s` rear clock drift correction, auto-pause rear & mute audio at `speed >= 4`, clean detachment when `rearEnabled === false`, and `video.onerror` event surfacing `mediaDisconnected: true`.

- [ ] **Step 4: Run player tests to verify pass**

Run: `npx vitest run src/player/`
Expected: All PASS.

- [ ] **Step 5: Implement UI components & keyboard shortcuts**

Build `HeaderBar.tsx`, `VideoStage.tsx`, `TimelineBar.tsx`, `TripsDrawer.tsx`, `ConfigurePopover.tsx`, and `useKeyboardShortcuts.ts` matching the v2 Footage-First mockup (`ddpai-overcooked-mockup-v2.html`), keeping `VideoStage` DOM-stable so swapping between `footage`, `cinema`, and `map` layouts never unmounts or reloads the `<video>` elements!

- [ ] **Step 6: Verify TypeScript build & tests, then commit**

Run: `npx vitest run src/player/; npx tsc --noEmit`
Expected: PASS, 0 TS errors.
Commit: `git add src/player/ src/components/ src/hooks/; git commit -m "feat(ui): add Footage-First layout, double-buffered DualPlayerEngine, and controls"`

---

### Task 5: Three.js Overcooked 3D Real-World Diorama Engine

**Files:**
- Create: `src/scene/projection.ts`
- Create: `src/scene/projection.test.ts`
- Create: `src/scene/carPhysics.ts`
- Create: `src/scene/carPhysics.test.ts`
- Create: `src/scene/overcookedCar.ts`
- Create: `src/scene/osmDioramaBuilder.ts`
- Create: `src/scene/osmDioramaBuilder.test.ts`
- Create: `src/scene/lightingAndTiltShift.ts`
- Create: `src/scene/pinsAndSignposts.ts`
- Create: `src/scene/OvercookedViewport.tsx`

**Interfaces:**
- Consumes: `src/types/ipc.ts` (`TripSummary`, `TripDetail`, `GpsSample`, `GsensorSample`, `EventPin`, `OsmCellData`, `AppSettings`)
- Produces:
  - `projection::createLocalProjector(originLat, originLon)` (`latLonToMeters(lat, lon) -> { x, z }`), `getCorridorCells(lat, lon) -> Array<{ cellX, cellY }>` (current 750 m cell + 1-cell ring using `CELL_DEG = 0.00675`)
  - `carPhysics::sampleCarTelemetry(detail: TripDetail, tSec: number, bumpThresholdG: number) -> CarPoseState` (`{ x, z, headingRad, speedKmh, pitchRad, rollRad, bounceY, braking, bumpAlert, hasGps }`)
  - `lightingAndTiltShift::resolveLightingMood(pref: AppSettings["lightingMood"], localHour: number) -> "day" | "sunset" | "night"` (`06:00–16:30` day, `16:30–18:45` sunset, `18:45–06:00` night)
  - `osmDioramaBuilder::speedToRibbonColor(speedKmh: number) -> number` (`0–15` -> `0xf59e0b`, `15–45` -> `0x10b981`, `45+` -> `0xef4444`), `buildCellGroup(cell: OsmCellData, projector, fallbackRoutePts) -> THREE.Group`
  - `OvercookedViewport.tsx`: React component mounting Three.js WebGL2 canvas (`tripDetail`, `allTrips`, `currentTimeSec`, `settings`, `mediaBaseUrl`, `mediaToken`, `requestOsmCell`, `onSeek`, `onSelectTrip`, `onCameraModeChange`).

- [ ] **Step 1: Write failing unit tests for `projection.ts`, `carPhysics.ts`, `lightingAndTiltShift.ts`, and `osmDioramaBuilder.ts`**

- `src/scene/projection.test.ts`:
  - `test_local_projector_and_corridor_cells`: origin `(-6.131, 106.690)` projects to `(0, 0)`; `getCorridorCells(-6.131, 106.690)` returns 9 unique `(cellX, cellY)` cells (3×3 ring).
- `src/scene/carPhysics.test.ts`:
  - `test_car_physics_brake_dive_turn_roll_and_bump_alert`: feed decelerating GPS (`40 -> 10 km/h` over 2 s) + turning heading (`0° -> 40°`) + `$GSENSOR` sample `normDeltaG = 0.52` -> asserts `braking === true`, `pitchRad > 0`, `Math.abs(rollRad) > 0.02`, `bumpAlert === true`.
  - `test_car_physics_holds_position_on_gps_loss`: feed `GpsSample` with `valid: false` -> asserts `hasGps === false`, returns last valid `(x, z)` and never `NaN` or `(0, 0)`.
- `src/scene/osmDioramaBuilder.test.ts`:
  - `test_speed_ribbon_color_ramp_and_lighting_hours`: asserts `speedToRibbonColor(10) === 0xf59e0b`, `speedToRibbonColor(30) === 0x10b981`, `speedToRibbonColor(65) === 0xef4444`; asserts `resolveLightingMood("auto", 12) === "day"`, `resolveLightingMood("auto", 17.5) === "sunset"`, `resolveLightingMood("auto", 22) === "night"`.
  - `test_diorama_renders_procedural_fallback_when_cell_empty`: pass `OsmCellData { offlineFallback: true, buildings: [], roads: [], waters: [], parks: [] }` plus route points -> asserts returned `THREE.Group` contains non-zero fallback stylized buildings/trees (`group.children.length > 0`).

- [ ] **Step 2: Run tests to verify failure**

Run: `npx vitest run src/scene/`
Expected: FAIL.

- [ ] **Step 3: Implement `projection.ts`, `carPhysics.ts`, `overcookedCar.ts`, `osmDioramaBuilder.ts`, `lightingAndTiltShift.ts`, `pinsAndSignposts.ts`, and `OvercookedViewport.tsx`**

Key implementation rules:
- `overcookedCar.ts`: Procedural low-poly 3D mesh supporting `van` (red Overcooked van), `suv` (teal), `hatch` (yellow), with 4 spinning wheel meshes, glowing red brake lights (`braking`), volumetric headlight cones (visible in `sunset`/`night`), roof rack, rising white sphere exhaust puffs when accelerating, and a floating comic `!` canvas sprite that pops for 1.2 s when `bumpAlert` triggers.
- `osmDioramaBuilder.ts`: Extrude real OSM building footprints into merged/instanced chunky geometries across 6 warm Overcooked palettes with pitched/stepped roofs and night emissive window material; render OSM roads as cream-bordered charcoal ribbons, water canals in stylized teal, parks with puffy low-poly trees; when `offlineFallback === true`, deterministically generate stylized neighborhood buildings & trees cleanly outside the road buffer (`>= 24 m` from GPS track).
- `lightingAndTiltShift.ts`: Three.js `DirectionalLight` (soft shadows) + `HemisphereLight` + fog per mood (`day`/`sunset`/`night`) + lightweight fullscreen `EffectComposer` / custom tilt-shift vertical-band blur shader pass (bypassed cleanly when `settings.tiltShiftEnabled === false`).
- `pinsAndSignposts.ts`: World Overview lightweight regional board rendering all `allTrips` glowing `overviewPath` ribbons + clickable numbered Overcooked stage flags (`Trip 1`..`Trip N`) without streaming city buildings; active trip renders bouncing 3D `EventPin` flags (raycast hover displays Polaroid thumbnail from `mediaBaseUrl`, click calls `onSeek`) and distance-culled wooden street-name signposts from OSM `road.name`.
- `OvercookedViewport.tsx`: Orbit drag + wheel zoom + 3 camera modes (`isometric` tilted chase, `arcade` behind-car low cam, `overview` regional stage map), smooth camera swoop transition on stage click, subtle "Offline Map Mode" and "GPS Signal Lost" corner badges when applicable, proper Three.js geometry/material/renderer disposal on unmount.

- [ ] **Step 4: Run tests and TypeScript check, then commit**

Run: `npx vitest run src/scene/; npx tsc --noEmit`
Expected: All PASS, 0 TS errors.
Commit: `git add src/scene/; git commit -m "feat(3d): add Three.js Overcooked OSM diorama, car physics, lighting, and pins"`

---

## Wave 2: Integration & Real `D:\DCIM` Verification

### Task 6: Tauri IPC Wiring, Full App Assembly & End-to-End Verification

**Files:**
- Modify: `src-tauri/src/lib.rs`
- Modify: `src-tauri/src/main.rs`
- Create: `src/api/tauriClient.ts`
- Modify: `src/App.tsx`
- Modify: `src/main.tsx`
- Modify: `src/index.css`

**Interfaces:**
- Consumes: All modules from Tasks 1–5 (`models`, `indexer`, `media_server`, `osm_cache`, `settings`, `DualPlayerEngine`, `HeaderBar`, `VideoStage`, `TimelineBar`, `TripsDrawer`, `ConfigurePopover`, `OvercookedViewport`, `useKeyboardShortcuts`).
- Produces: Complete runnable Windows Tauri v2 desktop binary (`ddpai-drive-world.exe`).

- [ ] **Step 1: Wire Rust Tauri commands and managed state in `src-tauri/src/lib.rs`**

Create `AppState` holding:
- `media_server: MediaServerHandle`
- `osm_cache: Arc<OsmCacheService>`
- `trips_cache: RwLock<HashMap<String, TripDetail>>`
- `settings_path: PathBuf`

Expose the 6 Tauri commands matching `src/types/ipc.ts`:
`detect_dcim_drives`, `load_dcim_catalog`, `get_trip_detail`, `get_osm_cell`, `load_settings`, `save_settings`.
Register `tauri_plugin_dialog::init()` for the "Open DCIM Folder" native picker.

- [ ] **Step 2: Implement `src/api/tauriClient.ts` and full `src/App.tsx`**

- `tauriClient.ts`: Thin typed wrapper around `@tauri-apps/api/core` `invoke()` and `@tauri-apps/plugin-dialog` `open({ directory: true })`.
- `App.tsx`:
  - On mount: load persisted `AppSettings`, auto-detect `DCIM` drive (preferring `lastDcimRoot` if still mounted, else first detected removable drive with `DCIM\200video\front`), index catalog, auto-load newest trip in Footage-First layout (`splitPct` default `68%`).
  - Wire draggable split divider (`40%–82%`, persisted via `save_settings` debounced 300 ms).
  - Keep `VideoStage` and `OvercookedViewport` mounted across layout transitions (`footage` / `cinema` / `map`) using CSS flex/positioning so switching layouts never interrupts video playback or reloads WebGL context.
  - Wire `DualPlayerEngine` `requestAnimationFrame` clock directly to `OvercookedViewport` `currentTimeSec` and `TimelineBar`.
  - Wire `useKeyboardShortcuts`, `TripsDrawer`, `ConfigurePopover`, and clean empty/error states ("Insert DDPAI SD card or pick DCIM folder", "SD card disconnected").

- [ ] **Step 3: Run full automated test suites and release check**

Run:
```powershell
cd C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world
cargo test --manifest-path src-tauri/Cargo.toml
npx vitest run
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
```
Expected: All Rust unit tests PASS, all Vitest unit tests PASS, Vite production build PASS, `cargo check` PASS with zero errors.

- [ ] **Step 4: Live end-to-end verification against real `D:\DCIM`**

Launch `npx tauri dev` and verify every spec acceptance criterion against `D:\DCIM`:
1. Auto-detects `D:\DCIM`, loads all 10 trips & 514 clips in `< 3s` without copying files.
2. Footage-First (68/32) plays real Front HEVC + Rear PiP smoothly; Swap F/R works; dragging split handle resizes live and persists across relaunch.
3. Scrubbing across 60 s clip boundaries transitions cleanly; `4x`/`8x` auto-pauses Rear PiP while Front stays smooth.
4. Overcooked 3D map streams real Jakarta OSM roads/buildings/water/parks around the car (and works offline on second launch from disk cache), car leans/dives/bounces with exhaust puffs and night headlights on the 22:06 trip, `201photo` pins preview real snapshots on hover and seek on click, and World Overview shows all 10 trips with clickable stage flags.

- [ ] **Step 5: Final commit**

```powershell
git add -A
git commit -m "feat: wire Tauri IPC, full Footage-First app shell, and verify against real DDPAI DCIM"
```
