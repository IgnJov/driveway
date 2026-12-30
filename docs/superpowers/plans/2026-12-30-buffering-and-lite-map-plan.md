# Low-Latency Streaming & Lite 3D Map Optimization Plan

> **For agentic workers (Gemini Helium Medium / Swarm):** Execute Task 1 first (adds two backwards-compatible `AppSettings` fields), then run Tasks 2, 3, and 4 in parallel (strictly disjoint files), then Task 5 (integration, release build & live screen smoke test). Use PowerShell 5.1 syntax (`;`, never `&&`).

**Goal:** Cut video buffering latency by ~3–5× (GPU HEVC decode probe, 250 ms fMP4 fragments, 360p PiP scaling, optional 1080p/Source Front toggle, earlier 8 s preload, debounced seeking, 0.45 s rear drift tolerance) and add a **Lite 3D Map** mode (`Full | Lite` toggle in `Configure ⚙` + on-map quick pill) that cuts GPU/CPU load by >70% (no shadows, no tilt-shift pass, DPR 1.0, 30 fps throttle + idle pause, flat building footprints, 1-cell corridor).

**Target Workspace:** `C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world`

---

## Global Constraints

- Existing `%APPDATA%\ddpai-drive-world\settings.json` MUST deserialize cleanly without resetting user preferences: annotate new `AppSettings` fields in `src-tauri/src/models.rs` with `#[serde(default = "...")]`.
- Preserve all existing passing Rust (`cargo test` 13+ passed) and Vitest (`npx.cmd vitest run` 21+ passed) tests.
- Never hard-require `-hwaccel d3d11va` without a runtime probe/fallback to CPU decode (some AMD drivers fail on `d3d11va` + `h264_amf` without `nv12`).
- Keep `VideoStage` DOM-stable across layout/quality changes.

## Review Focus

1. **Backwards-compatible `settings.json` load:** Old JSON missing `mapQuality` and `streamQuality` MUST deserialize with defaults `"full"` and `"1080p"` — pinned by `test_settings_deserializes_legacy_json_without_quality_fields` (Task 1).
2. **`height` query param validation on `/stream/`:** Must clamp `height` strictly to `240..=2160` (ignoring invalid/0/negative values) so malformed query params never break FFmpeg `-vf scale` — pinned by `test_parse_stream_height_clamps_bounds` (Task 2).
3. **Rear PiP drift & rapid scrubbing:** `DualPlayerEngine` must NOT reload Rear on `< 0.45s` drift, MUST preload next clip at `<= 8.0s`, and MUST pass `?height=360` for whichever channel is currently in PiP — pinned by `test_dual_player_uses_360p_for_pip_and_450ms_rear_drift` (Task 3).
4. **Lite 3D mode cell geometry:** `buildCellGroup(..., "lite")` MUST skip streetlamps, trees, and beveled roofs, rendering lightweight flat building footprints + curbed roads — pinned by `test_diorama_lite_mode_skips_heavy_props` (Task 4).

---

## Wave 0 (Sequential Contract Update)

### Task 1: Add `mapQuality` & `streamQuality` to Frozen Contracts (`models.rs`, `ipc.ts`)

**Files:**
- Modify: `src-tauri/src/models.rs`
- Modify: `src/types/ipc.ts`
- Modify: `src/App.tsx` (`DEFAULT_SETTINGS` only)

**Interfaces:**
- Produces on `AppSettings`:
  - Rust: `#[serde(default = "default_map_quality")] pub map_quality: String` (`"full"` | `"lite"`, default `"full"`), `#[serde(default = "default_stream_quality")] pub stream_quality: String` (`"1080p"` | `"source"`, default `"1080p"`).
  - TypeScript: `mapQuality: "full" | "lite"` and `streamQuality: "1080p" | "source"` on `AppSettings`.

- [ ] **Step 1: Add failing test `test_settings_deserializes_legacy_json_without_quality_fields` in `src-tauri/src/models.rs`**

Deserialize legacy JSON `{"layout":"footage","splitPct":68,"pipPos":"tr","carStyle":"van","lightingMood":"auto","cameraMode":"isometric","tiltShiftEnabled":true,"bumpThresholdG":0.35,"lastDcimRoot":null}` into `AppSettings` -> assert `map_quality == "full"` and `stream_quality == "1080p"`.

- [ ] **Step 2: Implement the 2 fields in `models.rs`, `ipc.ts`, and `App.tsx` `DEFAULT_SETTINGS`**

- [ ] **Step 3: Verify & commit**

Run: `cargo test --manifest-path src-tauri/Cargo.toml models; npx.cmd tsc --noEmit`
Commit: `git add src-tauri/src/models.rs src/types/ipc.ts src/App.tsx; git commit -m "feat(contracts): add backwards-compatible mapQuality and streamQuality settings"`

---

## Wave 1 (3 Disjoint Parallel Swarm Tracks)

### Task 2 (`rust-stream-opt`): Low-Latency FFmpeg Streaming, GPU Decode Probe & Resolution Scaling

**Files:**
- Modify: `src-tauri/src/media_server.rs`

**Interfaces:**
- Consumes: `StreamQuery { start: Option<f64>, height: Option<u32> }` on `GET /:token/stream/*rel_path?start=<sec>&height=<px>`.
- Produces:
  - `parse_stream_height(raw: Option<u32>) -> Option<u32>` (clamps to `240..=2160` if `Some(v)` where `v > 0`, returns `None` for `None` or `0`).
  - `detect_hwaccel_decode() -> Option<&'static [&'static str]>` (probes once at startup whether `-hwaccel d3d11va` succeeds on a tiny synthetic test with the selected H.264 encoder; falls back to `None` CPU decode cleanly if unsupported).

- [ ] **Step 1: Write failing test `test_parse_stream_height_clamps_bounds` in `src-tauri/src/media_server.rs`**

Assert `parse_stream_height(None) == None`, `parse_stream_height(Some(0)) == None`, `parse_stream_height(Some(100)) == Some(240)`, `parse_stream_height(Some(360)) == Some(360)`, `parse_stream_height(Some(9999)) == Some(2160)`.

- [ ] **Step 2: Update `serve_stream` in `src-tauri/src/media_server.rs`**

1. Add low-latency probe & flush flags:
   - Before `-i`: `["-probesize", "65536", "-analyzeduration", "200000", "-fflags", "nobuffer", "-flags", "low_delay"]` + probed `hwaccel` args (if any) + `["-ss", ...]` when `start_sec > 0.0`.
   - After `-map 0:v:0 -map 0:a:0?`: if `let Some(h) = parse_stream_height(query.height)`, pass `["-vf", &format!("scale=-2:'min(ih,{h})'")]` (never upscales!).
   - Output mux flags: `["-c:a", "copy", "-flush_packets", "1", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-frag_duration", "250000", "-f", "mp4", "pipe:1"]`.
2. Update `test_media_server_streams_h264_fmp4_from_real_clip` (`#[ignore]`) to also verify `?start=5&height=360` streams valid `ftyp+moov+moof` cleanly!

- [ ] **Step 3: Verify & commit**

Run:
```powershell
cargo test --manifest-path src-tauri/Cargo.toml media_server
cargo test --manifest-path src-tauri/Cargo.toml test_media_server_streams_h264_fmp4_from_real_clip -- --ignored --nocapture
```
Commit: `git add src-tauri/src/media_server.rs; git commit -m "perf(media): add d3d11va probe, 250ms fMP4 flush, and height scaling for low-latency streaming"`

---

### Task 3 (`player-opt`): 360p PiP Stream, 8s Preload, 450ms Rear Drift Tolerance & Debounced Scrubbing

**Files:**
- Modify: `src/player/DualPlayerEngine.ts`
- Modify: `src/player/DualPlayerEngine.test.ts`
- Modify: `src/components/TimelineBar.tsx`
- Modify: `src/components/ConfigurePopover.tsx`

**Interfaces:**
- Produces:
  - `buildStreamUrl(mediaBaseUrl, mediaToken, relPath, startSec = 0, maxHeight?: number)` (appends `&height=<px>` when `maxHeight` is defined).
  - `DualPlayerEngine::setStreamQuality(quality: '1080p' | 'source')` (reloads active hero stream only if quality changes; PiP channel ALWAYS requests `height = 360`, hero requests `1080` in `'1080p'` mode or `undefined` in `'source'` mode).
  - Updated constants: `PRELOAD_LOOKAHEAD_SEC = 8.0`, `REAR_DRIFT_THRESHOLD_SEC = 0.45`.
  - `ConfigurePopover.tsx`: add two segmented rows: **3D Map Quality** (`Full` | `Lite`) and **Video Stream** (`1080p Fast` | `Source 1600p`).
  - `TimelineBar.tsx`: debounce pointer/range scrub seeks (`140 ms`, flushing immediately on pointer-up / `change`) while updating the slider thumb visually at 60fps so dragging never floods FFmpeg.

- [ ] **Step 1: Write failing test `test_dual_player_uses_360p_for_pip_and_450ms_rear_drift` in `src/player/DualPlayerEngine.test.ts`**

Load a trip with `streamQuality = '1080p'` -> assert Front hero URL includes `height=1080`, Rear PiP URL includes `height=360`; simulate Rear drifting `0.30s` behind Front -> assert Rear does NOT reload; simulate `0.55s` drift -> assert Rear resyncs; advance Front to `remaining = 7.5s` -> assert next clip preloads.

- [ ] **Step 2: Implement changes in `DualPlayerEngine.ts`, `TimelineBar.tsx`, and `ConfigurePopover.tsx`**

Update existing `DualPlayerEngine.test.ts` assertions that tested the old `0.15s` / `4.0s` constants to match `0.45s` / `8.0s`.

- [ ] **Step 3: Verify & commit**

Run: `npx.cmd vitest run src/player/; npx.cmd tsc --noEmit`
Commit: `git add src/player/ src/components/TimelineBar.tsx src/components/ConfigurePopover.tsx; git commit -m "perf(player): add 360p PiP scaling, 8s preload, 450ms rear drift tolerance, and scrub debounce"`

---

### Task 4 (`lite-3d-map`): Lite 3D Diorama Mode (Flat Footprints, No Shadows/Tilt-Shift, DPR 1.0, 30fps, 1-Cell Corridor)

**Files:**
- Modify: `src/scene/projection.ts`
- Modify: `src/scene/osmDioramaBuilder.ts`
- Modify: `src/scene/osmDioramaBuilder.test.ts`
- Modify: `src/scene/OvercookedViewport.tsx`
- Modify: `src/scene/OvercookedViewport.test.ts`

**Interfaces:**
- Produces:
  - `projection::getCorridorCells(lat, lon, radius?: number)` (default `radius = 1` -> 3×3 = 9 cells for `full`; `radius = 0` -> 1 active cell for `lite`, or optionally `[active, next]` 1–2 cells).
  - `osmDioramaBuilder::buildCellGroup(cell, projector, fallbackRoutePts, mood, quality: "full" | "lite" = "full")`:
    - When `quality === "lite"`:
      - Render flat pastel building footprints (`THREE.ShapeGeometry` at `y = 0.12`, 6 shared `MeshBasicMaterial`s — zero `ExtrudeGeometry`, zero bevels, zero `castShadow`, zero facade window textures!).
      - Render clean curbed roads (skip streetlamps & skip low-poly park trees!).
      - Keep water canals and parks as simple flat `ShapeGeometry`.
      - When `offlineFallback`, render only the road ribbon + a few flat pastel footprint rectangles (zero 3D trees/lamps).
  - `OvercookedViewportProps`: optional `onMapQualityChange?: (q: "full" | "lite") => void`.
  - Inside `OvercookedViewport.tsx` when `settings.mapQuality === "lite"`:
    - Set `renderer.setPixelRatio(1)` and `renderer.shadowMap.enabled = false` (restore `Math.min(dpr, 2)` and `shadowMap.enabled = true` when switching back to `"full"`).
    - Bypass `postRig.composer` (always direct `renderer.render(scene, camera)`).
    - Throttle render loop to **30 fps** (`nowMs - lastRenderMs >= 33`)!
    - Rebuild loaded cell meshes cleanly when `settings.mapQuality` toggles between `"full"` and `"lite"`.
    - Add a compact **`Full` / `Lite`** toggle pill right in the top-right on-map quick HUD!

- [ ] **Step 1: Write failing tests in `osmDioramaBuilder.test.ts` and `OvercookedViewport.test.ts`**

- `test_diorama_lite_mode_skips_heavy_props`: call `buildCellGroup(cell, projector, [], "night", "lite")` with 1 building + 1 road + 1 park -> assert zero `isStreetlamp` children, zero `ExtrudeGeometry` meshes, and >= 1 flat building footprint mesh (`ShapeGeometry`).
- `test_corridor_cells_radius_zero_returns_single_cell`: assert `getCorridorCells(-6.13, 106.69, 0).length === 1` and `getCorridorCells(-6.13, 106.69, 1).length === 9`.

- [ ] **Step 2: Implement Lite mode in `projection.ts`, `osmDioramaBuilder.ts`, and `OvercookedViewport.tsx`**

- [ ] **Step 3: Verify & commit**

Run: `npx.cmd vitest run src/scene/; npx.cmd tsc --noEmit`
Commit: `git add src/scene/; git commit -m "perf(3d): add Lite 3D map mode (flat footprints, no shadows/tilt-shift, DPR 1, 30fps, 1-cell)"`

---

## Wave 2: Integration, Release Build & Live Smoke Verification

### Task 5 (`integrator-opt`): Wire `App.tsx`, Full Tests, Release Rebuild & Visual Verification

**Files:**
- Modify: `src/App.tsx` (pass `streamQuality` to `engineRef.current?.setStreamQuality(settings.streamQuality)` and `onMapQualityChange={(mapQuality) => updateSettings({ mapQuality })}` to `OvercookedViewport`)

- [ ] **Step 1: Wire `streamQuality` & `onMapQualityChange` in `src/App.tsx`**

- [ ] **Step 2: Run full test suites & standalone release rebuild**

Run:
```powershell
Get-Process -Name "ddpai-drive-world" -ErrorAction SilentlyContinue | Stop-Process -Force
cd C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world
cargo test --manifest-path src-tauri/Cargo.toml
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx.cmd vitest run
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx.cmd tauri build --no-bundle
```
Expected: All Rust & Vitest tests PASS, release `.exe` built cleanly.

- [ ] **Step 3: Live DPI-aware smoke test against real `D:\DCIM`**

Launch `src-tauri\target\release\ddpai-drive-world.exe`, wait 18s, verify `ffmpeg.exe` command lines include `-frag_duration 250000`, `-vf scale=-2:'min(ih,1080)'` (front) and `min(ih,360)` (rear PiP), capture DPI-aware screenshot `C:\Users\jovan\.gemini\antigravity\brain\a2a81ee9-198c-441e-b632-3a81d99ea12d\smoke_test_perf.png`, inspect via `read_file`, and verify the new `Full`/`Lite` pill appears cleanly in the on-map HUD with zero regressions.

- [ ] **Step 4: Commit**

Commit: `git add src/App.tsx; git commit -m "feat: wire streamQuality and Lite 3D map toggle in App shell"`
