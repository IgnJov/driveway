# Trip Selection & Incident Review Design

**Date:** 2026-12-30  
**Status:** Approved (Approach A)  
**Project:** `ddpai-drive-world`

## Goal

Make it fast to scan recorded trips, spot incidents on the timeline, and jump straight to the footage with context.

## Incident Sources

1. **Dashcam snapshot events (`201photo`)**: existing `EventPin` entries with front/rear photo paths.
2. **Clustered G-sensor bumps**: `gsensorSamples` where `normDeltaG >= settings.bumpThresholdG` (`0.35g` default in `AppSettings`), grouped with an `8s` cooldown (picking the peak-G sample per cluster), and deduplicated within `±3s` of any `201photo` pin.
   - Cluster label: `Hard impact` when `peakG >= max(threshold * 1.5, 0.55)`, otherwise `G-sensor bump`.
   - Active-trip clustering runs live in TypeScript (`src/player/incidents.ts`) so changing `settings.bumpThresholdG` updates markers and the Incidents tab immediately without re-indexing.

## UX Design (Approach A)

1. **Unified Drawer (`Trips | Incidents`)**
   - Slide-over drawer header switches between `Trips (N)` and `Incidents (M)`.
   - **Trips tab**: trips sorted newest-first, grouped under sticky local date headers (`Mon, Dec 28`), with an `Incidents only` filter toggle and rose (photo) / amber (bump) count badges per trip.
   - **Incidents tab**: `All | Photos | Bumps` filter pills; clickable incident cards showing kind badge, WIB time, trip offset, speed/peak-G metadata, and lazy-loaded `56×32` front/rear thumbnails for photo events. Clicking keeps the drawer open for rapid stepping.
2. **Interactive Timeline Markers & Stepper (`TimelineBar`)**
   - Rose circular dots for `201photo` pins (`z-20`).
   - Amber diamond markers for clustered G-sensor bumps (`z-10`).
   - Hovering any marker shows a compact floating preview card clamped to `[8%, 92%]`.
   - Right-side compact `◄ i/N ►` stepper (`[` / `]` shortcuts). Clicking `i/N` opens the drawer directly on the `Incidents` tab.
3. **Jump & Playback Behavior**
   - Jumping to an incident seeks to `max(0, incident.tSec - 3)` (3-second pre-roll) and starts playback if paused.
   - Keyboard shortcuts: `[` previous incident, `]` next incident, `Escape` closes drawers/popovers.

## Backend Summary Contract

`TripSummary` gains two backwards-compatible `#[serde(default)]` fields so `TripsDrawer` can show badges and filter immediately without fetching every `TripDetail`:

- `photoPinCount: usize`
- `bumpEventCount: usize` (counted at default `0.35g` / `8s` cooldown / `±3s` photo dedup)

## Non-Goals

- Manual user bookmarks or notes.
- Video clip export / trimming.
- Cross-trip bump timestamp lists for unloaded trips (summary counts only).
