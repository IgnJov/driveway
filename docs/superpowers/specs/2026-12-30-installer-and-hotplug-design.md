# Phase 4 — Auto-Detect SD Card Hot-Plug & Production Windows Installer

## Goal
Automatically detect and load a DDPAI SD card when inserted or reconnected, and produce production Windows installers (`.exe` NSIS and `.msi` WiX) for DriveWay.

## 1. SD Card Hot-Plug Watcher
- Pure helper module `src/player/hotplug.ts`:
  - `HotplugPollState`: `{ bootDone, loadingCatalog, hasCatalog, mediaDisconnected }`
  - `shouldPollHotplug(state)`: returns `true` only when `bootDone && !loadingCatalog && (!hasCatalog || mediaDisconnected)`. Never polls during active healthy playback so idle drives are not woken every 2.5s.
  - `pickHotplugDrive(drives, preferredRoot)`: returns `null` for an empty list, prefers a case-insensitive trimmed match for `preferredRoot`, otherwise returns `drives[0]`.
- React effect in `src/App.tsx`:
  - Polls `tauriClient.detectDcimDrives()` every `2500ms` while `hotplugActive` is `true`, guarded with `stopped` and `inFlight` flags to prevent overlapping calls.
  - Calls `openCatalogFromPath(target)` as soon as a drive appears and clears the interval.
  - Logs poll failures via `console.warn` instead of swallowing silently.
- UI status indicators:
  - Empty overlay (`showEmptyOverlay` in `src/App.tsx`): pulsing emerald dot + `Listening for DDPAI SD card…` while `hotplugActive` is `true`.
  - Disconnected overlay (`VideoStage.tsx`): pulsing amber dot + `Waiting for SD card reconnect…` below the error message.

## 2. Production Windows Installer
- Update `src-tauri/tauri.conf.json` `bundle` metadata:
  - `publisher`: `"DriveWay"`
  - `copyright`: `"Copyright (c) 2026 DriveWay"`
  - `shortDescription`: `"DDPAI dashcam viewer with 3D diorama & 2D navigation map"`
  - `longDescription`: full app summary
  - `windows.nsis.installMode`: `"currentUser"`
- Preserves `productName: "DriveWay"`, `version: "0.1.0"`, `identifier: "com.ddpai.driveworld"`, and Cargo binary name `ddpai-drive-world` so existing `%APPDATA%\ddpai-drive-world\` data (`settings.json`, `library.json`, OSM cache) remains intact.
- Targets remain `"all"` (NSIS `.exe` + WiX `.msi`).

## 3. FFmpeg Packaging Note
`resolve_ffmpeg_path()` in `src-tauri/src/media_server.rs` resolves `ffmpeg` from `PATH`, WinGet (`Gyan.FFmpeg*`), `C:\ffmpeg\bin`, and `C:\Program Files\ffmpeg\bin`. Bundling `ffmpeg.exe` (~130 MB) is intentionally omitted to keep the installer small; H.265 transcoding and clip export require `ffmpeg` on the machine (`winget install Gyan.FFmpeg`).

## 4. Verification
- `npx.cmd tsc --noEmit` exits 0.
- `npx.cmd vitest run` passes all test files including `src/player/hotplug.test.ts`.
- `cargo test --manifest-path src-tauri\Cargo.toml` passes.
- `npx.cmd tauri build` emits installers under `src-tauri\target\release\bundle\nsis\` and `src-tauri\target\release\bundle\msi\`.
- Live DPI-aware maximized smoke test captures `smoke_test_phase4_final.png` and exits with `ORPHAN_FFMPEG=0`.
