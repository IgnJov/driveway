# OSM Grade-Separated Road Layers & Highway Snapping Plan

> **For agentic workers (Gemini Helium Medium / Swarm):** Execute Task 1 first (adds backwards-compatible `layer`/`isBridge`/`isTunnel` fields to `OsmRoad`), then run Tasks 2 and 3 in parallel (strictly disjoint files), then Task 4 (full verification, release build & live screen smoke test). Use PowerShell 5.1 syntax (`;`, never `&&`).

**Goal:** Fix flat 4-way intersection artifacts on toll roads/overpasses (e.g., Tol JORR S crossing above Jl. RS Fatmawati underpass) by parsing OSM `layer`/`bridge`/`tunnel` tags, rendering grade-separated road heights with distinct motorway vs underpass styling, and biasing road snapping toward `motorway` at highway speeds.

**Architecture:** `osm_cache.rs` extracts `layer`, `bridge`, and `tunnel` from Overpass way tags and bumps the disk cache filename prefix to `cell_v2_` so previously cached flat cells auto-refresh. `osmDioramaBuilder.ts` renders tunnels dimmed below surface roads without yellow centerlines, surface roads at `y = 0.08`, and motorways/bridges elevated cleanly above (`y >= 0.18`) beneath the route ribbon (`y = 0.30`). `roadSnap.ts` uses `speedKmh` and `roadClass` to keep highway-speed vehicles locked on motorways rather than parallel frontage roads.

**Tech Stack:** Rust (Tauri v2, Serde, Reqwest), TypeScript, Three.js, Vitest.

**Target Workspace:** `C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world`

---

## Global Constraints

- Existing serialized `OsmRoad` JSON without `layer`/`isBridge`/`isTunnel` MUST deserialize cleanly via `#[serde(default)]` in Rust and optional fields in TypeScript.
- Preserve all existing passing Rust (`cargo test` 15+ passed) and Vitest (`npx.cmd vitest run` 24+ passed) tests.
- Keep `Lite` 3D map mode lightweight (no extra shadows, streetlamps, or heavy geometry).
- Route ribbon (`buildRouteRibbon`) MUST stay cleanly above elevated motorway/bridge decks (no z-fighting).

## Review Focus

1. **Legacy JSON compatibility on `OsmRoad`:** Old JSON missing `layer`, `isBridge`, `isTunnel` MUST deserialize to `0`, `false`, `false` — pinned by `test_osm_road_deserializes_legacy_json_without_layer_fields` (Task 1).
2. **Malformed OSM `layer` tags & implicit bridge/tunnel layers:** Non-numeric `layer` (e.g., `"abc"` or `"1;2"`), out-of-range `layer` (`99`), and `bridge=yes` / `tunnel=yes` without explicit `layer` MUST clamp safely to `-5..=5` and default to `+1` / `-1` — pinned by `test_parse_overpass_extracts_layer_bridge_tunnel` (Task 2).
3. **Cache invalidation without deleting user settings:** Stale v1 flat OSM cache files (`cell_{x}_{y}.json`) MUST NOT be served; `osm_cache.rs` uses `cell_v2_{x}_{y}.json` so real cells auto-refresh once — pinned by `test_osm_cache_disk_hit_skips_network` updated to `cell_v2_` (Task 2).
4. **Overpass vs underpass visual separation:** A `motorway` / `bridge` crossing a `tunnel` / `layer=-1` road MUST render strictly higher (`y > surfaceY > tunnelY`), and tunnel roads MUST NOT render bright yellow centerlines — pinned by `test_diorama_elevates_motorway_above_tunnel_and_omits_tunnel_centerline` (Task 3).
5. **Highway-speed snapping:** At `speedKmh >= 50`, a car between a `motorway` (6 m away) and a parallel `trunk`/`residential` frontage road (3 m away) MUST snap to the `motorway` — pinned by `test_road_snap_prefers_motorway_over_frontage_at_highway_speed` (Task 3).

---

## Wave 0 (Sequential Contract Update)

### Task 1 (`contracts-layers`): Add `layer`, `isBridge`, `isTunnel` to `OsmRoad`

**Files:**
- Modify: `src-tauri/src/models.rs`
- Modify: `src/types/ipc.ts`

**Interfaces:**
- Produces on `OsmRoad`:
  - Rust (`src-tauri/src/models.rs`):
    - `#[serde(default)] pub layer: i8`
    - `#[serde(default)] pub is_bridge: bool`
    - `#[serde(default)] pub is_tunnel: bool`
  - TypeScript (`src/types/ipc.ts`):
    - `layer?: number;`
    - `isBridge?: boolean;`
    - `isTunnel?: boolean;`

- [ ] **Step 1: Add failing test `test_osm_road_deserializes_legacy_json_without_layer_fields` in `src-tauri/src/models.rs`**

Deserialize `{"points":[[-6.29,106.79],[-6.29,106.78]],"name":"Tol JORR","class":"motorway","widthM":12.0}` into `OsmRoad` -> assert `layer == 0`, `!is_bridge`, `!is_tunnel`.

- [ ] **Step 2: Add the 3 fields to `OsmRoad` in `src-tauri/src/models.rs` and `src/types/ipc.ts`**

Also check if any test struct literal in `src-tauri/src/osm_cache.rs` constructs `OsmRoad` directly; if so, update it (or let Task 2 update `osm_cache.rs`).

- [ ] **Step 3: Verify & commit**

Run: `cd C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world; cargo test --manifest-path src-tauri/Cargo.toml models; npx.cmd tsc --noEmit`
Commit: `git add src-tauri/src/models.rs src/types/ipc.ts docs/superpowers/plans/2026-12-30-osm-road-layers-plan.md; git commit -m "feat(contracts): add layer, isBridge, and isTunnel fields to OsmRoad"`

---

## Wave 1 (2 Disjoint Parallel Swarm Tracks)

### Task 2 (`rust-osm-layers`): Parse OSM `layer`, `bridge`, `tunnel` & Bump Cache Prefix to `cell_v2_`

**Files:**
- Modify: `src-tauri/src/osm_cache.rs`

**Interfaces:**
- Consumes: `OsmRoad { points, name, class, width_m, layer, is_bridge, is_tunnel }` from Task 1.
- Produces:
  - `parse_road_layer(tags: &HashMap<String, String>) -> (i8, bool, bool)` returning `(layer, is_bridge, is_tunnel)`:
    - `is_bridge`: `tags.get("bridge")` is `Some(v)` where `!v.eq_ignore_ascii_case("no") && !v.is_empty()`
    - `is_tunnel`: `tags.get("tunnel")` is `Some(v)` where `!v.eq_ignore_ascii_case("no") && !v.is_empty()`
    - `layer`: parse `tags.get("layer")` first integer segment (splitting on `;` if multi-value), clamped to `-5..=5`; if missing or unparseable, return `1` if `is_bridge`, `-1` if `is_tunnel`, else `0`.
  - `cell_path`: `self.cache_dir.join(format!("cell_v2_{cell_x}_{cell_y}.json"))` (and `.tmp` matching `cell_v2_`).

- [ ] **Step 1: Add failing test `test_parse_overpass_extracts_layer_bridge_tunnel` in `src-tauri/src/osm_cache.rs`**

Test:
- `bridge=yes` without `layer` -> `(1, true, false)`
- `tunnel=yes` without `layer` -> `(-1, false, true)`
- `layer="-2"` -> `(-2, false, false)`
- `layer="99"` -> `(5, false, false)`
- `layer="abc"` -> `(0, false, false)`
- Update `test_osm_cache_disk_hit_skips_network` to write `cell_v2_15805_-909.json`.

- [ ] **Step 2: Implement `parse_road_layer`, wire into `parse_overpass_response`, and bump `cell_path` to `cell_v2_`**

- [ ] **Step 3: Verify (do NOT commit; Wave 2 commits cleanly)**

Run: `cd C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world; cargo test --manifest-path src-tauri/Cargo.toml osm_cache`

---

### Task 3 (`scene-road-layers`): Grade-Separated Road Rendering & Highway-Aware Road Snapping

**Files:**
- Modify: `src/scene/osmDioramaBuilder.ts`
- Modify: `src/scene/osmDioramaBuilder.test.ts`
- Modify: `src/scene/roadSnap.ts`
- Modify: `src/scene/roadSnap.test.ts`
- Modify: `src/scene/OvercookedViewport.tsx`

**Interfaces:**
- Produces:
  - `osmDioramaBuilder::computeRoadElevationY(road: Pick<OsmRoad, "class" | "layer" | "isBridge" | "isTunnel">): number`:
    - Tunnel (`road.isTunnel || (road.layer ?? 0) < 0`): `0.03`
    - Motorway or Bridge or `layer > 0`: `0.18 + Math.min(3, Math.max(0, road.layer ?? 0)) * 0.04`
    - Surface road (default): `0.08`
  - `osmDioramaBuilder::buildCellGroup`:
    - Tunnels/underpasses (`y <= 0.04`): dimmed asphalt `0x252a36`, NO cream curb (`curbColor = undefined`), NO yellow dashed centerline, NO streetlamps.
    - Motorways/bridges (`y >= 0.18`): clean highway asphalt `0x323846`, subtle light-slate guard curb `0x8c96a8`, white/pale lane dashes `0xdce4f0` (so crossing underpasses never show yellow intersection lines on top of the toll road).
    - Surface roads (`y === 0.08`): existing Overcooked asphalt `0x3b404e`, cream curb `0xf5ebd6`, yellow dashes.
    - Raise `buildRouteRibbon` base Y slightly (e.g. `0.32` instead of `0.18`) so the speed ribbon always sits cleanly above elevated motorway/bridge decks (`0.18..0.30`).
  - `roadSnap::ProjectedRoad`: add optional `roadClass?: string`, `isTunnel?: boolean`, `layer?: number`.
  - `roadSnap::computeSmoothedRoadSnap`: accept optional `speedKmh` on `pose` (`Pick<CarPoseState, "x" | "z" | "headingRad" | "hasGps"> & { speedKmh?: number }`). When `(pose.speedKmh ?? 0) >= 50`, apply score adjustment: `-5.0` for `motorway` / `motorway_link`, `+8.0` for `residential` / `service` / `living_street` or `isTunnel`.
  - `OvercookedViewport.tsx`: pass `roadClass: road.class`, `isTunnel: road.isTunnel`, `layer: road.layer` when populating `world.projectedRoads`.

- [ ] **Step 1: Add failing tests**

- `test_diorama_elevates_motorway_above_tunnel_and_omits_tunnel_centerline` in `src/scene/osmDioramaBuilder.test.ts`: build a cell with 1 `motorway` (`layer: 1, isBridge: true`) and 1 `primary` underpass (`layer: -1, isTunnel: true`) -> assert motorway mesh Y > surface (0.08) > tunnel mesh Y, and tunnel road group has NO `isCenterline` child.
- `test_road_snap_prefers_motorway_over_frontage_at_highway_speed` in `src/scene/roadSnap.test.ts`: car at `(0, 0)` moving West at `74 km/h`, `trunk` frontage road at `z = 3`, `motorway` at `z = -6` -> assert snap pulls toward `z = -6` (negative Z).

- [ ] **Step 2: Implement changes in `osmDioramaBuilder.ts`, `roadSnap.ts`, and `OvercookedViewport.tsx`**

- [ ] **Step 3: Verify (do NOT commit; Wave 2 commits cleanly)**

Run: `cd C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world; npx.cmd vitest run src/scene/; npx.cmd tsc --noEmit`

---

## Wave 2: Full Verification, Release Build & Live Screen Smoke Test

### Task 4 (`verify-layers`): Full Tests, Atomic Commits, Release Rebuild & Smoke Verification

- [ ] **Step 1: Run full Rust & frontend test suites and release rebuild**

```powershell
Get-Process -Name "ddpai-drive-world" -ErrorAction SilentlyContinue | Stop-Process -Force
cd C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world
cargo test --manifest-path src-tauri/Cargo.toml
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx.cmd tsc --noEmit
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx.cmd vitest run
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx.cmd tauri build --no-bundle
```

- [ ] **Step 2: Commit Wave 1 changes atomically**

```powershell
git add src-tauri/src/osm_cache.rs; git commit -m "feat(osm): parse road layer, bridge, and tunnel tags with v2 cache refresh"
git add src/scene/; git commit -m "feat(3d): render grade-separated road layers and bias highway road snapping"
```

- [ ] **Step 3: Live DPI-aware smoke test against `D:\DCIM`**

Launch `src-tauri\target\release\ddpai-drive-world.exe`, wait 18s, verify `cell_v2_*.json` files are created in `%LOCALAPPDATA%\ddpai-drive-world\osm-cache`, capture DPI-aware screenshot `C:\Users\jovan\.gemini\antigravity\brain\a2a81ee9-198c-441e-b632-3a81d99ea12d\smoke_test_layers.png`, inspect via `read_file`, then stop the app so no orphan `ffmpeg.exe` remains.
