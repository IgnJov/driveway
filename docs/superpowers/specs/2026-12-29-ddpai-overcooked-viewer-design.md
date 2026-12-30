# DDPAI Drive World — Desktop Dashcam Viewer & Overcooked 3D Map Design

**Date:** 2026-12-29  
**Target Workspace (post-approval):** `C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world`  
**Status:** Ready for User Approval (Builder Check Completed)

---

## 1. Intent & Why

Viewing DDPAI dashcam footage currently requires connecting a phone over slow dashcam Wi-Fi just to browse clips alongside a GPS map. Pulling the SD card (`D:\DCIM`) into a Windows PC gives instant high-bandwidth access, but standard media players treat the footage as 514 disconnected 1-minute front/rear files with no map or telemetry context.

**Goal:** A fast, direct-from-SD-card Windows desktop app (built with Rust) that turns a DDPAI SD card into continuous, scrubbable driving trips—putting **real dual-channel footage first** while pairing it with a delightful, configurable **Overcooked-style 3D miniature world map** built from real OpenStreetMap geography and synced to GPS + G-sensor telemetry.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals (v1)
- **Zero-copy direct SD card playback:** Open `D:\DCIM` (or any user-selected DDPAI DCIM folder) and play straight off the SD card with no upfront file copying or transcoding.
- **Continuous virtual trips:** Automatically group contiguous 60-second clips into continuous trips (>5 min gap starts a new trip) and scrub seamlessly across clip boundaries.
- **Dual-channel Front + Rear sync:** Main video + Rear Picture-in-Picture (configurable Top-Right / Top-Left / Off) with 1-click Front/Rear swap.
- **Footage-First configurable layouts:**
  - *Footage-First (Default):* ~68% hero footage + ~32% docked 3D Overcooked map, with a draggable divider and saved split ratio.
  - *Cinema + Corner Mini-Map:* Full-window footage with a floating 3D Overcooked corner diorama.
  - *Map-First Hub:* Full-window Overcooked 3D world map with a floating footage card.
  - Collapsible *Trips Drawer* and *Configure ⚙* popover (persisted locally).
- **Rich Overcooked 3D Real-World Map (all 5 selected enhancements):**
  1. **Real OSM → Overcooked Tabletop Diorama:** Extrude real OpenStreetMap buildings, roads, water/canals, and parks around the trip into chunky pastel/terracotta 3D blocks with contact shadows and subtle tilt-shift depth-of-field, cached locally for offline replay.
  2. **Telemetry-Driven Car Physics (`$GSENSOR` + GPS):** Brake-dive + glowing brake lights, turn body-roll, bump bounce, speed-reactive exhaust puffs, and comic `!` bubble on G-sensor bumps/hard stops. Selectable toy car styles (Red Van, Teal SUV, Yellow Hatch).
  3. **Auto Time-of-Day Lighting:** Automatically switches between Day, Golden Hour, and Night (glowing windows, streetlamps, sweeping headlight beams) based on clip local timestamp, with manual override.
  4. **World Overview "Stage Map" + Event Pins:** Overview mode lays all detected trips on the 3D map with clickable stage flags; speed-colored route ribbon; 3D floating pins for real `201photo` locked snapshots (hover thumbnail preview, click to seek).
  5. **Switchable 3D Cameras & OSM Signposts:** Tilt-isometric Overcooked chase (default), low arcade behind-car cam, free orbit/overview, and wooden intersection street-name signposts from OSM.

### Non-Goals (v1)
- Video editing, clip trimming/export, or re-encoding (deferred to v2).
- Dashcam Wi-Fi live streaming or firmware management.
- Cross-platform Linux/macOS packaging (Windows-first; Tauri/Three.js stays portable by structure, not explicitly tested outside Windows in v1).
- Multi-vendor dashcam format support beyond DDPAI's DCIM layout.

### Anti-Goals
- **No slow import wait:** Copying or transcoding 514 MP4s (~70 GB) before playback is a failure.
- **No 3D clutter obscuring footage:** Real dashcam video is the primary surface by default; the 3D map must never starve the video frame or drop video playback frames.
- **No online lock-in:** Must still render the stylized GPS road ribbon, car physics, and footage cleanly when offline or if OpenStreetMap Overpass is rate-limited.

---

## 3. Verified Constraints & Real SD Card Data Formats

Verified directly against `D:\DCIM`:
- **Video (`200video/front`, `200video/rear`):** 514 front + 514 rear `.mp4` files, `ftypisom`, faststart (`moov` at front), **H.265/HEVC (`hvc1`) + AAC (`mp4a`)**, 1:1 timestamp pairing:
  - Front: `YYYYMMDDHHMMSS_DDDD.mp4` (~140 MB / 60 s, **~19.6 Mbps**)
  - Rear: `YYYYMMDDHHMMSS_DDDD_A.mp4` (~60 MB / 60 s, **~8.4 Mbps**)
- **Event Photos (`201photo/front`, `201photo/rear`):** Locked G-sensor snapshots named `G_<YYYYMMDDHHMMSS>_<OFFSET_SEC>_<DUR>_L.jpg` (front) and `U_<YYYYMMDDHHMMSS>_<OFFSET_SEC>_<DUR>_L.jpg` (rear), mapping directly to clip start timestamp + offset seconds. Matching front/rear event pairs within ±2s merge into one 3D map pin (front thumbnail primary, toggleable rear preview).
- **GPS + G-Sensor (`203gps/*.gpx` + `203gps/tar/*.git`):**
  - Loose `.gpx` files (most recent ~25 clips) and 100 POSIX `.tar` archives named `.git` (older clips) contain **NMEA 0183 + DDPAI lines** (not XML):
    - `$GPSCAMTIME YYYYMMDDHHMMSS` (camera local clock at clip start)
    - `$GPRMC,...` (up to 1 Hz UTC time, status `A`=valid / `V`=void, lat/lon, speed in knots, track angle)
    - `$GPGGA,...` (altitude, satellite count)
    - `$GSENSOR,X,Y,Z,CAM_LOCAL_EPOCH_MS` (~2 Hz plain-text CSV; raw counts with stationary gravity vector magnitude `||g|| ≈ 1183` split across tilted axes due to windshield mount angle; timestamp is camera local clock expressed as UTC epoch ms)
  - **Observed data hazards (must handle defensively):**
    1. **Camera RTC vs GPS UTC drift & non-uniform lines:** Observed ~3m 27s offset between `$GPSCAMTIME` (local WIB) and `$GPRMC` UTC+7, AND `$GPRMC` can drop seconds during brief glitches (e.g., jumping from `15:27:52` to `15:27:56`). **Sync rule:** Match `.gpx` to `.mp4` first by exact `YYYYMMDDHHMMSS` prefix, then nearest clip within `±3s` of `$GPSCAMTIME` (ignoring orphan `.gpx` from overwritten older video). Within each clip, compute `t_rel` from `$GPRMC` UTC timestamp deltas anchored to the clip's first sample and `$GSENSOR` `CAM_LOCAL_EPOCH_MS` deltas—never by array row index.
    2. **Void GPS fixes (`V`):** Underground/parking clips contain `$GPRMC,...,V,,,` with empty lat/lon. Preserve last valid position (or mark clip as "No GPS Fix") without jumping to `(0, 0)`.
    3. **Corrupt/trailing binary padding:** Some `.gpx` files contain trailing non-UTF-8/FAT sector bytes after `$GSENSORENDTIME`. Parser must read raw bytes line-by-line (`BufRead::split(b'\n')`), decode lossily/filter lines starting with `$`, and ignore garbage bytes without failing the file.
- **Host Windows Environment & Target Scope (v1):**
  - Target is personal Windows 10/11 PCs with the Microsoft HEVC Video Extension installed (`Microsoft.HEVCVideoExtensionFirstParty` 2.4.172.0 and `Microsoft Edge WebView2 Runtime` 159.x are verified installed on this PC).
  - Node.js + npm, Visual Studio Community, and `winget` are installed.
  - `rustup` / `cargo` are not yet installed (prerequisite step at start of implementation).

---

## 4. Approaches Considered (ADR)

| Approach | Summary | Pros | Cons |
|---|---|---|---|
| **1. Tauri v2 (Rust Backend + Edge WebView2 HEVC + Three.js)** *(Chosen)* | Rust handles SD indexing, tar/NMEA/`$GSENSOR` parsing, OSM disk caching, and local HTTP byte-range streaming. Edge WebView2 plays HEVC natively via Windows MediaFoundation; Three.js renders the Overcooked 3D world. | Small native binary (~10 MB); zero-copy hardware HEVC using installed Windows codec; rapid high-polish Footage-First UI + rich WebGL2 shaders/tilt-shift; clean separation of Rust data engine and 3D renderer. | Hybrid Rust + TypeScript stack; seamless 60s clip transitions rely on double-buffered `<video>` preloading; depends on Windows HEVC extension. |
| **2. Tauri v2 + Rust `ffmpeg`/fMP4 Remux Streamer + Three.js** | Same as #1, but Rust remuxes contiguous 60s clips via bundled `ffmpeg` into a single fragmented MP4/MSE stream (or `libmpv`). | Frame-exact virtual single stream; works without Windows HEVC extension; enables lossless export later. | Bundles 50–80 MB media binaries; extra process/remux complexity for v1 viewing. |
| **3. 100% Pure Rust (`Bevy` + `egui` + Rust FFmpeg/GStreamer)** | Native `wgpu` 3D engine + `egui` UI + custom Rust dual-HEVC decoder into GPU textures. | Single-language Rust; native game-engine performance. | High engineering cost for custom dual-stream HEVC + audio sync, seeking, and polished resizable desktop UI. |

**Decision:** **Approach 1 (Tauri v2 + WebView2 HEVC + Three.js)**.  
**Consequences & Milestone 0 Gate:** Validate real `D:\DCIM` HEVC playback + double-buffered clip handoff in Edge WebView2 as the very first implementation milestone (Milestone 0).
- **Clip-boundary seam bar:** Best-effort zero-copy double-buffered handoff targeting `< 120 ms` visual seam (brief audio micro-gap acceptable on 60 s boundaries to avoid re-encoding). If boundary stutter is unacceptable while HEVC decoding works, upgrade `DualPlayerEngine` + local streamer to fMP4/MSE concatenation.
- **Decode failure gate:** If Edge WebView2 cannot decode DDPAI's `hvc1` stream at all in Milestone 0, stop and decide between an on-the-fly FFmpeg H.264 local transcode bridge vs. embedded `libmpv` before building the full player UI.

---

## 5. System Architecture (C4)

### C4 Context & Containers
- **User (Driver on Windows PC)** plugs in DDPAI SD card (`D:\DCIM`) and launches **DDPAI Drive World**.
- **Container 1 — Rust Core (Tauri v2 Process):**
  - `SdIndexer`: Scans `200video`, `201photo`, `203gps`, and `203gps/tar/*.git` (streaming POSIX tar reader) in parallel (`rayon`), builds immutable `DriveCatalog` (trips, clips, telemetry timeline, event pins).
  - `MediaServer`: Lightweight local `127.0.0.1` Axum/Hyper HTTP server (ephemeral port, bound strictly to loopback with a per-session random bearer/path token) serving `206 Partial Content` byte-ranges directly from SD card MP4s & event JPGs—zero disk copying.
  - `OsmCacheService`: Queries Overpass API on demand for small corridor grid cells (~750 m × 750 m) around the active playback window (roads, buildings, water, parks, street names), simplifies & normalizes into compact local JSON tiles cached permanently in `%LOCALAPPDATA%\ddpai-drive-world\osm-cache\`. Enforces explicit connect/read timeouts (5s/15s), max 1 concurrent request, polite rate-limiting, and seamless offline fallback.
  - `SettingsStore`: Persists user layout mode, split ratio, PiP preference, car model, lighting override, and last SD folder path as JSON in app config dir.
- **Container 2 — WebView2 Frontend (React + TypeScript + Three.js):**
  - `DualPlayerEngine`: Manages double-buffered `<video>` slots (Active + Preload) for Front and Rear streams, exposing a single continuous trip clock (`0 .. tripDurationSec`), seek, play/pause, playback speed (`0.5x–8x`), and F/R swap.
  - `OvercookedScene` (Three.js WebGL2): Instanced stylized OSM city meshes, speed-colored route ribbon, physics-driven Overcooked car, dynamic Day/Golden/Night lighting + headlights, tilt-shift post-process, 3D event/stage pins, street signposts, and camera controller.
  - `AppShell`: Footage-First default layout with draggable split divider, Cinema + Mini-Map mode, Map-First Hub, collapsible Trips drawer, Configure popover, and unified multi-clip scrubber.

### Data & Playback Flow

```mermaid
flowchart LR
    SD["SD Card (D:\DCIM)\nMP4 + .gpx + tar/*.git + 201photo"] --> IDX["Rust SdIndexer\n(Zero-Copy Scan)"]
    SD --> HTTP["Rust Loopback Range Server\n(127.0.0.1 + Session Token)"]
    OSM["OpenStreetMap\nOverpass API"] --> CACHE["Rust OsmCacheService\n(Disk Tile Cache)"]

    IDX -->|"Tauri IPC: Trips, Telemetry, Pins"| SHELL["WebView2 AppShell\n(Footage-First / Cinema / Map-First)"]
    HTTP -->|"HTTP 206 HEVC Stream"| PLAYER["DualPlayerEngine\n(Double-Buffered Front + Rear)"]
    CACHE -->|"Simplified 3D GeoJSON"| SCENE["Three.js OvercookedScene\n(Diorama + Car Physics + Pins)"]

    PLAYER <-->|"Master Trip Clock (60fps sync)"| SCENE
    SHELL <-->|"Scrub / Pin Click / Layout Config"| PLAYER
    SHELL <-->|"Camera / Car / Mood / Stage Click"| SCENE
```

---

## 6. Key Component Designs & Behavioral Contracts

### 6.1 Trip Grouping & Telemetry Synchronization (My Calls — Verify)
- **Trip boundary rule:** Clips sorted chronologically by filename timestamp (`YYYYMMDDHHMMSS`). A gap `> 300s` (5 minutes) between `clip[i].start + clip[i].duration` and `clip[i+1].start` starts a new Trip.
- **Exact clip duration:** Read real duration from MP4 `moov/mvhd` header bytes in Rust (tiny ~32 KB head read per clip, fast because `moov` is at file start) rather than trusting the nominal `_0060` filename, preventing timeline drift across 100-clip trips.
- **GPS-to-video alignment & mount-angle-independent car physics:**
  1. Match each `.gpx` (loose or inside `tar/*.git`) to its `.mp4` clip by exact `YYYYMMDDHHMMSS` prefix, falling back to nearest clip start within `±3s` of `$GPSCAMTIME` (discarding orphan `.gpx` outside available video).
  2. Within each clip, compute `t_rel` from `$GPRMC` UTC timestamp deltas anchored to the clip's first sample (handling dropped seconds cleanly without drift) and `$GSENSOR` `t_rel = (cam_local_epoch_ms - first_gsensor_ms) / 1000.0`.
  3. **Mount-angle-independent physics:** Because the dashcam is mounted at an arbitrary windshield tilt (`||g|| ≈ 1183` raw counts split across axes), drive **brake-dive** and **turn body-roll** from smoothed GPS longitudinal acceleration (`dv/dt`) and centripetal lateral acceleration (`v · dθ/dt`). Drive **suspension bounce & bump `!` comic alerts** from high-pass `$GSENSOR` vector magnitude normalized by each trip's median gravity norm: `Δg(t) = | ||a(t)|| - median(||a||) | / median(||a||)`, triggering a bump alert above `0.35g` (configurable).
  4. Attach `201photo` snapshots (`G_`/`U_<CLIP_TS>_<OFFSET>_..._L.jpg`) to `clip.tripOffsetSec + OFFSET`, deduplicating matching front/rear pairs within ±2s into one 3D map pin with interpolated `(lat, lon)`.

### 6.2 Seamless Dual-Channel HEVC Playback
- **Double-buffered clip handoff:** Keep two `<video>` elements per camera channel (`frontA`/`frontB`, `rearA`/`rearB`). When the active clip enters its final 4 seconds, assign the next clip's Range URL to the standby `<video>` and call `load()` (paused at `t = 0`). On `ended` (or `remaining < 0.08s`), swap visibility atomically and call `play()`.
- **Rear camera sync & high-speed degradation (`4x`/`8x`):** Combined Front (~19.6 Mbps) + Rear (~8.4 Mbps) dual HEVC decode stays synced up to `2x` (Rear slaves to Front, soft-correcting drift `> 0.15s`). At `4x` and `8x` playback speeds, automatically pause Rear PiP (showing a subtle "Rear paused at 4x+" badge) and mute audio so hardware MediaFoundation decoding and SD card read throughput stay dedicated to smooth Front footage without dropping frames. When Rear PiP is set to `Off`, pause and detach the rear `<video>` entirely.
- **Playback speed:** Support `0.5x, 1x, 2x, 4x, 8x`.

### 6.3 Overcooked 3D Real-World Diorama (Three.js)
- **Coordinate projection:** Local tangent-plane meters centered on the active trip's bounding box (or full SD card centroid in World Overview) to avoid WebGL float32 jitter.
- **Corridor-Streamed OSM Geometry → Stylized Overcooked World:**
  - Stream small **750 m × 750 m grid cells** on demand ONLY for the active camera/car corridor (current cell + 1-cell ring ahead along the trip route), cached permanently on disk. This avoids Overpass timeouts/rate limits in dense urban areas like Jakarta and keeps WebGL2 memory bounded.
  - Render buildings using **`InstancedMesh` / merged buffer geometry** grouped by 6 warm Overcooked palettes (terracotta, butter, coral, mint, cream, coastal blue) with extruded walls + stylized pitched/stepped roofs and dark-warm night emissive windows.
  - Render stylized low-poly puffy trees scattered inside OSM parks and beside sidewalks (deterministic PRNG seeded by cell coordinates so worlds stay consistent).
  - Render real OSM road network as rounded cream-bordered charcoal ribbons; overlay the driven GPS spline as a **speed-colored ribbon**: `0–15 km/h` slow traffic (`#f59e0b` amber), `15–45 km/h` steady city cruise (`#10b981` emerald), `45+ km/h` fast/highway (`#ef4444` coral-red).
  - Render intersection street names from OSM `highway.name` as clean wooden signpost sprites (culled by distance so labels never overlap).
- **Tilt-shift & lighting:**
  - Lightweight custom shader pass (vertical-band soft blur near top & bottom of viewport, toggleable in Configure ⚙ for low-end GPUs) + directional shadow map + warm hemisphere fill.
  - **Auto Time-of-Day:** Derived from active clip local hour (06:00–16:30 Day, 16:30–18:45 Golden Hour, 18:45–06:00 Night with glowing windows, streetlamps, and volumetric headlight cones).
- **Overcooked Car & Physics:**
  - Procedural low-poly 3D mesh (no external `.glb` download needed) with 3 selectable bodies (Red Overcooked Van, Teal SUV, Yellow Hatch), spinning wheels, roof rack, headlights, brake lights.
  - Driven at 60fps from interpolated GPS + normalized `$GSENSOR`: forward deceleration pitches nose down + lights brake LEDs; heading rate + speed rolls chassis into turns; normalized `$GSENSOR` spikes bounce suspension + pop a brief cartoon `!` sprite; moving acceleration emits rising cartoon exhaust puff particles.
- **World Overview "Stage Map" (Lightweight Regional LOD):**
  - Pressing *World Overview* (or switching to Map-First zoomed out) pulls the camera out to frame all detected trips on a **lightweight stylized regional board** (all 10 trips' glowing speed-colored GPS ribbons, clickable numbered Overcooked Stage Flags `Trip 1`..`Trip 10`, coarse ground/water/arterial roads—no full 3D building extrusion across the entire city). Clicking any stage flag swoops the camera down into that trip and activates full 3D corridor streaming around the car.
- **Event Pins (`201photo`):**
  - Bouncing 3D flags along the road at each deduplicated `201photo` timestamp. Hovering displays a floating Polaroid-style preview loaded directly from `201photo/front/*.jpg` (with quick Front/Rear photo flip if a matching `U_*.jpg` exists); clicking seeks video & car directly to that moment.

### 6.4 Configurable UI & Persistence
- **Default state on launch:** Auto-detects mounted DDPAI drive (checks removable drives for `DCIM\200video\front`), or offers a clean "Open DCIM Folder" picker + remembers last opened path. Opens directly into the newest trip in **Footage-First (68/32)** layout.
- **Layouts:** `Footage-First` (draggable split 40%–82%), `Cinema + Corner Mini-Map` (full footage + draggable/resizable corner 3D diorama), `Map-First` (full 3D world + floating footage card).
- **Keyboard shortcuts:** `Space` play/pause, `←/→` ±5s, `Shift+←/→` ±30s, `S` swap front/rear, `M` cycle layout, `O` toggle Follow/Overview, `1/2/3` camera angles.

---

## 7. Reliability, Edge Cases & Security Boundaries

- **SD Card Unplugged / Read Errors:** HTTP range server returns clean `404`/`503`; frontend shows a non-crashing "SD card disconnected — Reconnect or pick folder" banner without losing UI state.
- **Offline / Overpass Rate Limit / Timeout:** Disk cache checked first; Overpass calls use 5s connect / 15s read timeout + exponential backoff with jitter + max 1 concurrent request; if unreachable, the 3D scene immediately falls back to rendering the real GPS road ribbon, procedural stylized neighborhood blocks/trees, car physics, and event pins seamlessly with a subtle "Offline Map Mode" badge.
- **Loopback Media Security:** Local HTTP server binds strictly to `127.0.0.1`, validates canonicalized paths remain strictly inside the user-selected `DCIM` root (preventing path traversal), and requires a random per-launch token in the request path.
- **No GPS / Partial GPS:** Clips with `V` (void) GPS records still play continuously in video; 3D map parks the car at the last known coordinate with a subtle "GPS Signal Lost" pill until fix resumes.

---

## 8. What's Left to the Builder

- Exact Rust crate selection (e.g., `tauri` v2, `axum` or `tiny_http`, `tar`, `mp4parse`, `reqwest`, `rayon`, `serde`), TypeScript bundler (Vite + React + Tailwind + Three.js), and internal module file layout.
- Exact Overpass QL query batching radius and polygon simplification tolerances.
- Exact tilt-shift shader kernel parameters and low-poly car vertex coordinates.
- Unit tests for `.gpx`/`.git` tar parsing (including corrupt trailing bytes, clock drift, `V` fixes), `moov` duration parsing, trip grouping, and path-traversal validation.
- Milestone 0 verification: confirm real `D:\DCIM\200video\front\*.mp4` HEVC playback and clip-to-clip handoff in Edge WebView2 before building the full UI.
