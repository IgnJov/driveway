# DriveWay

**DriveWay** is a Windows desktop dashcam viewer for **DDPAI Mola N3 Pro** SD cards. It streams front and rear footage directly from your SD card with zero copying, synchronized with a 3D Overcooked-style diorama map, a 2D dark/satellite navigation map, an incident timeline, clip & GPX export, and signed in-app auto-updates.

[![Release](https://img.shields.io/github/v/release/IgnJov/driveway?label=latest)](https://github.com/IgnJov/driveway/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-0078D6)](https://github.com/IgnJov/driveway/releases/latest)
[![Wiki](https://img.shields.io/badge/docs-GitHub%20Wiki-amber)](https://github.com/IgnJov/driveway/wiki)

## Download & Install

1. Download the latest Windows installer from **[Releases](https://github.com/IgnJov/driveway/releases/latest)**:
   - **NSIS installer (recommended):** `DriveWay_x.y.z_x64-setup.exe` (per-user install, no admin required)
   - **MSI installer:** `DriveWay_x.y.z_x64_en-US.msi`
2. Ensure **FFmpeg** is available on your `PATH` (or bundled alongside the app) for H.265 → fMP4 live transcoding and clip export.
3. Subsequent updates are delivered automatically via the built-in signed updater (`Check for updates` in **Configure** or the header update pill when a new version is published).

## Key Features

- **Zero-Copy Dual-Channel Playback:** Streams front and rear MP4 footage directly from `DCIM` via an authenticated local HTTP server with `0.5x–8x` speed control, drift correction, hardware-accelerated fMP4 transcoding, and SD card hot-plug detection.
- **Dual Map Engines:**
  - **3D Diorama (`Full` / `Lite`):** Three.js Overcooked-style diorama built from cached OpenStreetMap Overpass data, with grade-separated roads, directional road snapping, auto time-of-day lighting, tilt-shift post-processing, route ribbon, and a `240°` SVG mini speedometer.
  - **2D Navigation Map:** Canvas Web Mercator map supporting **Dark** (keyless Esri `World_Street_Map` with dark-mode filter) and **Satellite** (Esri `World_Imagery`) tile styles with lookahead prefetching.
- **Cockpit Dashboard & Trip Library:** Overview dashboard with an all-trips SVG route map, incident feed, trip bookmarks, notes, and off-SD-card trip archiving to protect against dashcam loop-overwrite.
- **Premiere-Style Timeline Export:** Mark In/Out ranges directly on the timeline to export `front`, `rear`, or `pip` MP4 clips and **GPX 1.1** route tracks via FFmpeg.
- **Signed In-App Auto-Updater:** Powered by `tauri-plugin-updater` and `tauri-plugin-process` with Ed25519 signature verification against GitHub Releases.

## Architecture Overview

```mermaid
flowchart LR
    SD["DDPAI SD Card<br/>(DCIM / Front / Rear / GPX)"] --> Indexer["Rust Indexer<br/>indexer.rs · gps_parser.rs · mp4_duration.rs"]
    SD --> Media["Local Axum Media Server<br/>media_server.rs (Token + Range + FFmpeg fMP4)"]
    Indexer --> State["Tauri AppState<br/>lib.rs · models.rs"]
    OSM["Overpass API"] --> Cache["OSM Disk Cache<br/>osm_cache.rs"]
    Cache --> State
    State <-->|Tauri IPC| UI["React + TypeScript Shell<br/>App.tsx · DashboardView · TimelineBar"]
    Media -->|HTTP 206 / fMP4| Player["DualPlayerEngine<br/>VideoStage.tsx"]
    UI --> Map3D["3D Diorama<br/>OvercookedViewport.tsx (Three.js)"]
    UI --> Map2D["2D Nav Map<br/>NavMap2D.tsx (Canvas)"]
    State --> Export["FFmpeg & GPX Exporter<br/>exporter.rs · library.rs"]
```

For deep architectural details, communities, and data-flow invariants, see the **[GitHub Wiki](https://github.com/IgnJov/driveway/wiki)**.

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Desktop Shell** | Tauri v2, `tauri-plugin-dialog`, `tauri-plugin-updater`, `tauri-plugin-process` |
| **Backend (Rust)** | Axum 0.7, Tokio, Tower-HTTP, Rayon, Reqwest (rustls), Serde, Chrono, Tar |
| **Frontend** | React 18, TypeScript 5.7, Vite 6, Tailwind CSS 3, Three.js 0.172 |
| **Media & Geo** | FFmpeg (H.264/HEVC fMP4 streaming & export), OpenStreetMap Overpass API, Esri ArcGIS tiles |
| **Testing** | Vitest + Testing Library + jsdom, Cargo unit & integration tests |

## Repository Layout

```text
.
├── .github/workflows/release.yml   # Windows CI: signed Tauri build + latest.json release
├── docs/                           # Design specs and implementation plans
├── src/
│   ├── App.tsx                     # Root shell & persistent view orchestration
│   ├── api/tauriClient.ts          # Typed Tauri IPC client
│   ├── components/                 # HeaderBar, DashboardView, VideoStage, TimelineBar,
│   │                               # TripsDrawer, ConfigurePopover, MiniSpeedometer, SplashScreen
│   ├── hooks/                      # useAppUpdater, useKeyboardShortcuts
│   ├── player/                     # DualPlayerEngine, exportRange, incidents, libraryHelpers,
│   │                               # dashboardMap, hotplug, sparkline, tripClock
│   ├── scene/                      # OvercookedViewport, NavMap2D, osmDioramaBuilder,
│   │                               # overcookedCar, lightingAndTiltShift, pinsAndSignposts,
│   │                               # projection, roadSnap, carPhysics, navMapMath
│   └── types/ipc.ts                # Frozen frontend IPC contracts
└── src-tauri/
    ├── tauri.conf.json             # Bundle metadata, icons & updater public key/endpoint
    ├── capabilities/default.json   # Tauri v2 permissions
    └── src/
        ├── lib.rs                  # AppState, Tauri commands & plugin registration
        ├── indexer.rs              # DCIM drive detection & trip grouping
        ├── gps_parser.rs           # Raw-byte GPX / NMEA / $GSENSOR parser
        ├── mp4_duration.rs         # MP4 moov/mvhd duration reader
        ├── media_server.rs         # Authenticated Axum HTTP 206 & FFmpeg fMP4 server
        ├── osm_cache.rs            # Overpass cell fetcher & disk cache
        ├── exporter.rs             # FFmpeg MP4 (front/rear/pip) & GPX 1.1 exporter
        ├── library.rs              # Off-SD-card trip archiving & library.json metadata
        ├── settings.rs             # settings.json persistence
        └── models.rs               # Shared Serde structs
```

## Local Development

### Prerequisites
- Node.js 20+ and npm
- Rust stable toolchain (with MSVC build tools on Windows)
- WebView2 runtime (included on Windows 11)
- FFmpeg in `PATH`

### Commands

```bash
# Install frontend dependencies
npm ci

# Run frontend typecheck + production bundle
npm run build

# Run frontend unit tests (Vitest)
npm test

# Run Rust tests
cargo test --manifest-path src-tauri/Cargo.toml

# Launch desktop app in dev mode
npm run tauri dev

# Build local installers
npm run tauri build
```

## Documentation

- **[Wiki Home](https://github.com/IgnJov/driveway/wiki)**
- **[Architecture](https://github.com/IgnJov/driveway/wiki/Architecture)**
- **[Map Engines](https://github.com/IgnJov/driveway/wiki/Map-Engines)**
- **[Video Streaming and Export](https://github.com/IgnJov/driveway/wiki/Video-Streaming-and-Export)**
- **[Data Formats and Storage](https://github.com/IgnJov/driveway/wiki/Data-Formats-and-Storage)**
- **[Development and Releases](https://github.com/IgnJov/driveway/wiki/Development-and-Releases)**

## License

Copyright (c) 2026 DriveWay.
