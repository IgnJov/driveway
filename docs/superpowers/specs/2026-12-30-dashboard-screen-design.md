# Dashboard Screen Design (DDPAI Drive World)

**Date:** 2026-12-30  
**Status:** Draft — awaiting approval  
**Visual Reference:** [ddpai-dashboard-mockup.html](file:///C:/Users/jovan/.gemini/antigravity/brain/a2a81ee9-198c-441e-b632-3a81d99ea12d/ddpai-dashboard-mockup.html) (Approaches 1 + 2 inside the Polestar / Rivian Cockpit theme)

## 1. Intent & Why

Opening DDPAI Drive World currently drops the user straight into playing the newest trip, keeping the rest of the SD card and its flagged incidents tucked inside the slide-over drawer. Adding a dedicated **Dashboard** landing screen turns the app into a proper SD-card desktop hub: users immediately see all drives, total telemetry, an interactive route map, and flagged photo/bump events across *every* trip — while keeping 1-click access to Footage, Cinema, and Map views with zero reload latency.

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Default Landing Screen:** Open directly onto the Dashboard once the SD card catalog finishes indexing (`showDashboard = true` on initial load).
- **Two Dashboard Sub-Tabs:**
  - **Overview (Approach 1):**
    - 4-metric SD card summary strip: Total Drives (+ clip count), Total Distance (km), Drive Time & Peak Speed (km/h), and Flagged Incidents (total + rose photo count + amber bump count).
    - Interactive dark SVG **All-Trips Route Map** plotted from each trip's `overviewPath` — hovering/clicking a route highlights the matching trip card and exposes a 1-click `Open Trip` action.
    - **Incident Spotlight** showing the latest flagged photos & bumps across the SD card with 1-click `Play -3s`.
    - **Recent Trips Grid** (newest first) with mini SVG route sparklines, duration, clip count, max speed, and rose/amber incident pills.
  - **All Incidents (Approach 2):**
    - Cross-trip feed of every photo capture and G-sensor bump across the entire SD card.
    - `All | Photos | Bumps` filter pills plus a live **Min G-Sensor** threshold slider (`0.25g – 0.60g`, step `0.05g`).
    - Lazy-loaded front/rear photo thumbnails (using the existing `${cleanBase}/${token}/media/${cleanRel}` URL format) and peak G-force bars for bump cards.
    - 1-click `Replay (-3s)` jumping directly into that trip's footage 3 seconds before the event.
- **Instant Player Integration:** Header integrates `Dashboard` alongside `Footage | Cinema | Map`. Entering Dashboard pauses playback automatically so audio/video does not play unseen behind it; clicking any trip card, map route, or `Replay (-3s)` hides Dashboard, switches to `Footage`, seeks if needed, and starts playback.
- **Zero Extra Disk I/O:** Build the cross-trip incident list during the existing `index_dcim` pass from already-parsed `event_pins`, `gps_samples`, and `gsensor_samples`.

### Non-Goals
- Approach 3 (**Driving Analytics Console**: daily distance histograms, speed-zone distributions, day/night split, sortable full trip table) — deferred to a later iteration.
- Video transcoding, clipping, or export.
- Changing existing `TripsDrawer` or `TimelineBar` behavior.

### Anti-Goals
- Unmounting `<video>` elements or the Three.js WebGL `<canvas>` when switching to/from Dashboard.
- Adding heavy charting or map-tile dependencies for the 2D route overview.
- Re-indexing the SD card when adjusting the G-sensor threshold slider.

## 3. Approaches Considered

| Approach | Summary | Decision |
| --- | --- | --- |
| **1. Cockpit Home & Trip Hub** | Summary strip + interactive All-Trips vector route map + Incident Spotlight + newest-first trip cards. | **Selected** (default `Overview` sub-tab) |
| **2. Incident-First Safety Hub** | Cross-trip photo/bump feed with live G-threshold slider and 1-click `Replay (-3s)`. | **Selected** (`All Incidents` sub-tab) |
| **3. Driving Analytics Console** | Daily distance bar chart, speed-zone breakdown, day/night split, sortable trip table. | **Deferred** (out of scope for this pass) |

## 4. Architecture & Data Contract

### Rust Backend (`src-tauri/src/models.rs`, `src-tauri/src/indexer.rs`)
- Add `CatalogIncident` struct (`#[serde(rename_all = "camelCase")]`):
  - `id: String`
  - `trip_id: String`
  - `trip_index: usize`
  - `trip_start_local_iso: String`
  - `kind: String` (`"photo"` | `"bump"`)
  - `t_sec: f64`
  - `label: String`
  - `peak_g: Option<f64>`
  - `speed_kmh: Option<f64>`
  - `front_photo_rel_path: Option<String>`
  - `rear_photo_rel_path: Option<String>`
- Add `#[serde(default)] pub incidents: Vec<CatalogIncident>` to `DriveCatalog` (backwards-compatible with older serialized catalogs).
- Populate `DriveCatalog.incidents` inside `index_dcim`:
  - Collect all photo pins (`kind = "photo"`) and clustered G-sensor bumps (`kind = "bump"`) using a **`0.25g` floor**, **`8s` cooldown**, and **`±3s` photo-pin dedup** so the frontend slider (`0.25g – 0.60g`) can filter live without re-indexing.
  - Attach nearest valid `speed_kmh` (from `gps_samples`) and local `peak_g` (from `gsensor_samples`) when available.
  - Sort newest trip first, then descending timestamp within each trip.
  - Note: keep `TripSummary.photo_pin_count` / `bump_event_count` semantics intact (`0.35g` default threshold).

### Frontend
- **`src/types/ipc.ts`:** Add `CatalogIncident` interface and optional `incidents?: CatalogIncident[]` on `DriveCatalog`.
- **`src/player/dashboardMap.ts` (+ `src/player/dashboardMap.test.ts`):**
  - Pure SVG projection helper that maps `[lat, lon][]` `overviewPath` arrays into normalized `(x, y)` coordinates within a target viewBox with configurable padding.
  - Handles empty/no-GPS trips, invalid/non-finite coords, and single-point bounds cleanly (center point fallback instead of `NaN` / divide-by-zero).
- **`src/components/DashboardView.tsx`:**
  - Full-pane obsidian overlay (`absolute inset-0 z-35`) rendered inside `<main>` using `.cockpit-surface` `14px` cards, `8px` gutters, `amber-400` accents, rose photo dots, and amber bump diamonds.
  - Contains `Overview` and `All Incidents` sub-tabs.
  - Reuses `buildIncidentMediaUrl(mediaBaseUrl, mediaToken, relPath)` for lazy photo thumbnails.
- **`src/components/HeaderBar.tsx`:**
  - Add `Dashboard` button cleanly beside `Footage | Cinema | Map` in the segmented workspace switcher (`Dashboard | Footage | Cinema | Map`).
  - Keep existing `Trip {activeTrip.index + 1}` numbering convention unchanged.
- **`src/App.tsx`:**
  - Add `showDashboard` state initialized to `true` when a catalog is loaded on startup (and reset appropriately when opening a new DCIM folder).
  - Keep `VideoStage` and `OvercookedViewport` mounted in the exact same tree slots across all modes.
  - Entering Dashboard pauses `DualPlayerEngine` if currently playing.
  - `handleOpenTripFromDashboard(tripId)`: loads trip, hides Dashboard, switches `layout = 'footage'`, and starts playback.
  - `handleReplayIncidentFromDashboard(incident)`: loads `incident.tripId` (skipping reload if already loaded), seeks to `Math.max(0, incident.tSec - 3)`, hides Dashboard, switches `layout = 'footage'`, and starts playback.
  - Hide/dim `<TimelineBar />` cleanly when `showDashboard` is active (or keep it visible — builder call: hide `<TimelineBar />` while on Dashboard so Dashboard gets maximum vertical space, showing it immediately on entering Footage/Cinema/Map).

## 5. Builder Calls (Minor Details)
- **Trip labeling:** Preserve existing `Trip {trip.index + 1}` display convention across Dashboard cards, map badge, and incident labels.
- **Map route colors:** Cycle a curated high-contrast dark-mode palette (`amber-400`, `sky-400`, `emerald-400`, `rose-400`, `violet-400`, `cyan-400`, `orange-400`) deterministically by trip index.
- **Timeline visibility:** Hide `<TimelineBar />` while `showDashboard === true` to maximize Dashboard space; keep `VideoStage` / `OvercookedViewport` mounted in `<main>`.
- **Incident `Replay (-3s)` race safety:** When switching trips from the Dashboard to replay an incident, pass the target `seekSec` directly into the trip load flow (or seek immediately after `engine.loadTrip(...)`) so it lands cleanly at `Math.max(0, tSec - 3)` without flashing `00:00`.

## 6. Verification Plan
1. `cargo test` in `src-tauri`: verify `CatalogIncident` serialization/deserialization (`#[serde(default)]`), `0.25g` floor, `8s` cooldown, `±3s` photo dedup, and newest-first sorting.
2. `npx.cmd tsc --noEmit` → exit `0`.
3. `npx.cmd vitest run` → all tests including new `dashboardMap.test.ts` pass.
4. Stop running `ddpai-drive-world` / `ffmpeg`, run `npx.cmd tauri build --no-bundle` → exit `0`.
5. Live DPI-aware foreground smoke test (`20s` wait) inspected via `read_file`, verifying:
   - App opens directly onto the Dashboard landing screen with real `D:\DCIM` trips, summary strip, All-Trips route map, Incident Spotlight, and trip cards.
   - `0` orphan `ffmpeg.exe` processes after exit.
