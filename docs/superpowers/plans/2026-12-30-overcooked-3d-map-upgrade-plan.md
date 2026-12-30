# Overcooked 3D Map Visualization Upgrade Plan

> **For agentic workers (Gemini Helium Medium / Swarm):** Execute tasks in order (or run Tasks 1–4 in parallel since their files are strictly disjoint, then Task 5, then Task 6). Use PowerShell 5.1 syntax (`;`, never `&&`). Do NOT declare done without passing the Task 6 live screen smoke test and inspecting the captured screenshot.

**Goal:** Eliminate the dark/empty initial 3D map state seen in `smoke_test_dual_cam.png` and upgrade the Three.js scene into a vibrant, readable, Overcooked-style miniature tabletop world with textured terrain, curbed dashed roads, chunky 3D speed ribbons, cozy lit night buildings + streetlamps, larger toy car with contact shadow, bouncy cell pop-ins, and compact on-map quick controls.

**Target Workspace:** `C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world`

---

## Global Constraints

- Preserve all existing IPC types (`src/types/ipc.ts`, `src-tauri/src/models.rs`) and existing passing tests (`cargo test` 12+ passed, `npx.cmd vitest run` 10+ passed).
- Keep Three.js WebGL2 memory bounded: reuse shared procedural canvas textures and materials per cell/mood, and dispose all geometries/materials/textures cleanly in `disposeObject3D` and on unmount.
- Never replace real OSM buildings with fake ones when OSM succeeds; only use procedural fallback when `offlineFallback === true` or cell has zero OSM features.
- Keep `VideoStage` and `DualPlayerEngine` untouched.

## Review Focus

1. **Trip starts parked with `GPS Signal Lost` (`pose.hasGps === false`):** Map MUST still stream the initial 3×3 OSM cells around the trip's first valid GPS coordinate instead of staying empty — pinned by `test_initial_corridor_anchor_uses_first_valid_gps` (Task 5).
2. **Long 48 km drives moving beyond `±1200 m` from origin:** Ground plane MUST follow the car (snapped to tile grid) so the car never drives off the edge into black void — pinned by `test_ground_anchor_snaps_to_car_grid` (Task 5).
3. **WebGL2 `1px` `LineSegments` limit on Windows ANGLE:** Route ribbons MUST use 3D quad-strip `Mesh` geometry (`BufferGeometry`) rather than `THREE.LineSegments` — pinned by `test_active_route_ribbon_uses_mesh_quad_strip` (Task 4).
4. **Overpass primary endpoint rate-limiting (`429`/`504`) in dense Jakarta cells:** `OsmCacheService` MUST fall back to a secondary mirror before returning `offline_fallback: true` — pinned by `test_osm_cache_tries_fallback_mirror_before_offline` (Task 1).

---

## Task 1: Overpass Mirror Fallback in `src-tauri/src/osm_cache.rs`

**Files:**
- Modify: `src-tauri/src/osm_cache.rs`

**Interfaces:**
- Produces: `OsmCacheService::with_mirrors(cache_dir: PathBuf, urls: Vec<String>, connect_timeout: Duration, request_timeout: Duration) -> Self` (keeping `OsmCacheService::new` and `OsmCacheService::with_config` backwards-compatible).

- [ ] **Step 1: Write failing test `test_osm_cache_tries_fallback_mirror_before_offline`**

Start a tiny local Axum/TcpListener mock returning valid Overpass JSON on `url_good`, pass `[unreachable_url, url_good]` to `OsmCacheService::with_mirrors`, call `get_cell(10, 20)` -> assert `res.offline_fallback == false` and cached JSON written to disk.

- [ ] **Step 2: Run test to verify failure**

Run: `cargo test --manifest-path src-tauri/Cargo.toml test_osm_cache_tries_fallback_mirror_before_offline`
Expected: FAIL (method not found).

- [ ] **Step 3: Implement mirror list fallback in `src-tauri/src/osm_cache.rs`**

Update `OsmCacheService` to hold `overpass_urls: Vec<String>` with default `["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]`. Inside `get_cell`, iterate through `overpass_urls` under the single-flight semaphore; return on the first HTTP 200 valid Overpass payload, otherwise try next mirror, and only return `offline_fallback_cell` if all mirrors fail.

- [ ] **Step 4: Verify & commit**

Run: `cargo test --manifest-path src-tauri/Cargo.toml osm_cache`
Expected: All PASS.
Commit: `git add src-tauri/src/osm_cache.rs; git commit -m "feat(osm): add Overpass mirror fallback before offline mode"`

---

## Task 2: Overcooked Architecture, Dashed Curbed Roads & Streetlamps in `src/scene/osmDioramaBuilder.ts`

**Files:**
- Modify: `src/scene/osmDioramaBuilder.ts`
- Modify: `src/scene/osmDioramaBuilder.test.ts`

**Interfaces:**
- Produces:
  - `createMeadowGroundTexture(mood: LightingMood) -> THREE.CanvasTexture` (subtle Overcooked patchwork grass/tile canvas texture, tiled via `RepeatWrapping`)
  - `createFacadeWindowTexture(wallHex: number, mood: LightingMood) -> THREE.CanvasTexture` (warm multi-pane lit windows in `sunset`/`night`, subtle pastel shutters in `day`; cached by `wallHex + mood`)
  - Updated `buildCellGroup(cell, projector, fallbackRoutePts, mood)` adding:
    1. **Curbed roads with dashed centerlines** (cream border + charcoal asphalt + dashed yellow/cream center strip on roads with `width >= 6m`).
    2. **Pitched gable / stepped Overcooked roofs** + facade window textures (replace single flat `buildWindowStrip` bar).
    3. **Cozy streetlamps** placed every ~45 m along roads (slender dark pole + warm glowing lantern bulb + soft additive ground light pool visible in `sunset`/`night`).
    4. **Bouncy pop-in metadata:** set `group.userData.popStartSec = -1` (initialized on first frame by `OvercookedViewport`) and `group.scale.set(1, 0.01, 1)` when `animatePopIn` is enabled (default `false` in unit tests or handled in `OvercookedViewport`).

- [ ] **Step 1: Write failing test `test_diorama_builds_curbed_roads_window_textures_and_streetlamps`**

In `src/scene/osmDioramaBuilder.test.ts`:
Pass a synthetic `OsmCellData` with 1 building (`heightM: 12`), 1 road (`widthM: 8`, length ~120 m), `offlineFallback: false` in `night` mood -> assert `buildCellGroup` produces a road dashed centerline mesh, at least 1 streetlamp group (`userData.isStreetlamp === true`), and `createMeadowGroundTexture("night")` returns a `THREE.CanvasTexture`.

- [ ] **Step 2: Run test to verify failure**

Run: `npx.cmd vitest run src/scene/osmDioramaBuilder.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement upgrades in `src/scene/osmDioramaBuilder.ts`**

Keep procedural canvas textures cached in module-level `Map<string, THREE.CanvasTexture>` (guard `document.createElement("canvas").getContext("2d")` returning `null` in `jsdom` tests so tests never throw!). Ensure `disposeObject3D` does NOT dispose shared cached textures (mark `tex.userData.shared = true`).

- [ ] **Step 4: Verify & commit**

Run: `npx.cmd vitest run src/scene/osmDioramaBuilder.test.ts; npx.cmd tsc --noEmit`
Expected: PASS, 0 TS errors.
Commit: `git add src/scene/osmDioramaBuilder.ts src/scene/osmDioramaBuilder.test.ts; git commit -m "feat(3d): add dashed curbed roads, lit facade windows, streetlamps, and meadow texture"`

---

## Task 3: Readable Diorama-Scale Overcooked Toy Car in `src/scene/overcookedCar.ts`

**Files:**
- Modify: `src/scene/overcookedCar.ts`
- Modify: `src/scene/carPhysics.test.ts` (add 1 car controller check)

**Interfaces:**
- Keeps `createOvercookedCar(initialStyle)` signature identical.

- [ ] **Step 1: Write failing test `test_overcooked_car_uses_diorama_scale_and_contact_shadow`**

Create car via `createOvercookedCar("van")`, call `update(...)` with `speedKmh: 30, rollRad: 0.12` -> assert `car.group.scale.x >= 1.6`, a child named `"contact-shadow"` exists, and a child named `"ground-halo"` exists.

- [ ] **Step 2: Run test to verify failure**

Run: `npx.cmd vitest run src/scene/carPhysics.test.ts`
Expected: FAIL.

- [ ] **Step 3: Upgrade `src/scene/overcookedCar.ts`**

- Scale `root.scale.setScalar(1.7)` so the toy vehicle reads clearly from Overcooked isometric camera height.
- Add a soft radial-gradient dark `"contact-shadow"` plane directly under the wheels (`y = 0.06`) plus a subtle pulsing `"ground-halo"` ring (`THREE.RingGeometry`) in warm Overcooked orange (`0xff7b3a`) so the player always spots the car instantly in busy city tiles.
- Rotate front wheel pivot groups slightly (`±0.35 rad` clamped) proportional to `pose.rollRad` so front wheels visibly steer into turns.
- Brighten headlight cones (`opacity: 0.34` in night, `0.2` in sunset) and add subtle warm emissive headlight lenses on the front bumper.

- [ ] **Step 4: Verify & commit**

Run: `npx.cmd vitest run src/scene/carPhysics.test.ts; npx.cmd tsc --noEmit`
Expected: PASS, 0 TS errors.
Commit: `git add src/scene/overcookedCar.ts src/scene/carPhysics.test.ts; git commit -m "feat(3d): scale Overcooked toy car with contact shadow, ground halo, and front-wheel steering"`

---

## Task 4: Chunky 3D Quad-Strip Route Ribbons in `src/scene/pinsAndSignposts.ts`

**Files:**
- Modify: `src/scene/pinsAndSignposts.ts`
- Create: `src/scene/pinsAndSignposts.test.ts`

**Interfaces:**
- Produces:
  - `buildActiveRouteRibbon(detail: TripDetail, projector: LocalProjector) -> ActiveRouteRibbonHandle` (or `THREE.Group` with `userData.updateProgress(tSec: number)` method) using a real 3D `THREE.Mesh` quad strip (`width = 3.2 m`, `y = 0.28`, vertex colors split between bright glowing driven path and softer upcoming path) — NO `THREE.LineSegments`.
  - Updated `buildWorldOverviewBoard` using chunky 3D quad-strip meshes (`width = 2.6`) for all trips' paths so they read clearly on Windows WebGL2.

- [ ] **Step 1: Write failing test `test_active_route_ribbon_uses_mesh_quad_strip`**

In `src/scene/pinsAndSignposts.test.ts`:
Build `buildActiveRouteRibbon` with 4 valid GPS samples -> assert group contains at least one `THREE.Mesh` with `BufferGeometry` (`position` count >= 8) and zero `THREE.LineSegments`.

- [ ] **Step 2: Run test to verify failure**

Run: `npx.cmd vitest run src/scene/pinsAndSignposts.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement 3D quad-strip ribbons in `src/scene/pinsAndSignposts.ts`**

Build a shared `createColoredRibbonMesh(pts: Array<{ x: number; z: number; colorHex: number }>, widthM: number, y: number)` helper producing a double-sided `MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.92 })` quad strip. Use it in both `buildActiveRouteRibbon` (with a cream/dark under-glow border + speed-colored top ribbon, plus `userData.updateProgress` dimming upcoming segments slightly) and `buildWorldOverviewBoard`.

- [ ] **Step 4: Verify & commit**

Run: `npx.cmd vitest run src/scene/pinsAndSignposts.test.ts; npx.cmd tsc --noEmit`
Expected: PASS, 0 TS errors.
Commit: `git add src/scene/pinsAndSignposts.ts src/scene/pinsAndSignposts.test.ts; git commit -m "feat(3d): replace 1px LineSegments with chunky 3D quad-strip speed ribbons"`

---

## Task 5: Fix Empty Initial Map, Car-Anchored Ground, Pop-In Animation & On-Map Quick HUD

**Files:**
- Modify: `src/scene/OvercookedViewport.tsx`
- Modify: `src/scene/lightingAndTiltShift.ts`
- Modify: `src/App.tsx` (pass `onLightingMoodChange` callback to `OvercookedViewport`)
- Create: `src/scene/OvercookedViewport.test.ts`

**Interfaces:**
- Produces helper functions exported from `src/scene/OvercookedViewport.tsx`:
  - `getInitialStreamAnchor(detail: TripDetail | null) -> { lat: number; lon: number } | null` (returns first valid `gpsSamples` entry, falling back to `summary.overviewPath[0]`)
  - `snapGroundAnchor(x: number, z: number, gridStep = 80) -> { x: number; z: number }`
- Optional prop on `OvercookedViewportProps`: `onLightingMoodChange?: (mood: AppSettings["lightingMood"]) => void`.

- [ ] **Step 1: Write failing tests in `src/scene/OvercookedViewport.test.ts`**

- `test_initial_corridor_anchor_uses_first_valid_gps`: feed `TripDetail` whose first 2 samples have `valid: false` and 3rd sample has `valid: true, lat: -6.13, lon: 106.69` -> assert `getInitialStreamAnchor` returns `{ lat: -6.13, lon: 106.69 }`.
- `test_ground_anchor_snaps_to_car_grid`: `snapGroundAnchor(2450, -1830, 80)` returns `{ x: 2480, z: -1840 }` (keeps ground centered under car even on 48 km drives).

- [ ] **Step 2: Run tests to verify failure**

Run: `npx.cmd vitest run src/scene/OvercookedViewport.test.ts`
Expected: FAIL.

- [ ] **Step 3: Update `src/scene/OvercookedViewport.tsx`, `src/scene/lightingAndTiltShift.ts`, and `src/App.tsx`**

1. **Immediate corridor stream on trip load:** When `tripDetail` loads, call `triggerCorridorStream(anchor.lat, anchor.lon)` immediately using `getInitialStreamAnchor(tripDetail)` — even if `t = 0` has `pose.hasGps === false`! Also keep streaming around `pose` whenever `pose.hasGps === true`.
2. **Car-anchored textured ground plane:** Apply `createMeadowGroundTexture(mood)` (`repeat.set(30, 30)`) to `groundMesh` and snap `groundMesh.position.set(snapped.x, -0.05, snapped.z)` every frame so the car never drives into black void on 48 km trips. Refresh `groundMesh` texture when `mood` changes.
3. **Bouncy `easeOutBack` cell pop-in:** When a new `cellGroup` is added to `cellsGroup`, set `cellGroup.scale.y = 0.01` and animate `scale.y` to `1.0` over `0.45s` with `easeOutBack` in the rAF loop.
4. **On-map quick HUD + loading indicator:**
   - Top-right compact floating buttons: Camera mode pill (`Iso` / `Arcade` / `Overview`), `Reset` button (resets `orbitRef` yaw/pitch/zoom), and Lighting quick cycle pill (`Auto` / `Day` / `Golden` / `Night`) wired via `onLightingMoodChange` in `App.tsx`.
   - Top-left subtle `Streaming OSM tiles...` pill while `inflightCount > 0`.
5. **Cozy Night readability (`lightingAndTiltShift.ts`):** Ensure `night` mood uses `bg: 0x1b2645`, `groundColor: 0x2f4858`, `hemiIntensity: 1.15`, `sunIntensity: 1.15` so buildings, dashed roads, and streetlamps read clearly even at `20:43` local time.

- [ ] **Step 4: Verify & commit**

Run: `npx.cmd vitest run; npx.cmd tsc --noEmit`
Expected: All Vitest tests PASS, 0 TS errors.
Commit: `git add src/scene/OvercookedViewport.tsx src/scene/OvercookedViewport.test.ts src/scene/lightingAndTiltShift.ts src/App.tsx; git commit -m "feat(3d): fix parked OSM streaming, anchor meadow ground, add pop-in animation and map HUD"`

---

## Task 6: Full Test Suite, Standalone Release Build & Live Screen Smoke Test

**Files:**
- Verify only (fix any visual or runtime issue caught in the screenshot before finishing).

- [ ] **Step 1: Run all Rust + Vitest tests and rebuild standalone release exe**

Run:
```powershell
cd C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world
cargo test --manifest-path src-tauri/Cargo.toml
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx.cmd vitest run
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx.cmd tauri build --no-bundle
```
Expected: All Rust & Vitest tests PASS, release `.exe` built cleanly.

- [ ] **Step 2: Run live DPI-aware screen smoke test against real `D:\DCIM` and inspect screenshot**

Launch `src-tauri\target\release\ddpai-drive-world.exe`, wait 20 seconds (allowing `D:\DCIM` indexing, concurrent Front+Rear `h264_amf` streams, and initial 3×3 OSM tiles to load), capture DPI-aware full-window screenshot to `C:\Users\jovan\.gemini\antigravity\brain\a2a81ee9-198c-441e-b632-3a81d99ea12d\smoke_test_map_upgraded.png`, kill the process, and inspect the PNG with `read_file`.

Verify visually in the screenshot:
- Front + Rear PiP real footage playing cleanly (no error modal).
- Right 3D panel shows **textured terrain** (not pure black void), **curbed roads + chunky colored route ribbon**, **3D Overcooked buildings/trees**, **larger toy car with contact shadow & halo**, and **on-map quick HUD** (`Iso/Arcade/Overview`, `Reset`, lighting pill).
