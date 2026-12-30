# DriveWay — Phase 3: 2D Dark Navigation & Satellite Map Toggle

**Date:** 2026-12-30  
**Status:** Implementing

## Goals
1. Provide a crisp 2D navigation map mode (`Full | Lite | 2D`) alongside the 3D Overcooked diorama for instant street and toll-exit verification.
2. Support both `Dark` (CartoDB Dark Matter) and `Sat` (Esri World Imagery) raster tiles with a clean obsidian grid offline fallback.
3. Pause Three.js WebGL rendering while in 2D mode without unmounting the WebGL context.

## Architecture
- Zero new npm dependencies and zero Rust backend changes (`AppSettings.map_quality` is already a `String`, so `"full" | "lite" | "2d"` persists automatically).
- `src/scene/navMapMath.ts`: Pure Web Mercator projection, visible tile enumeration, tile URL builder (`dark` cycles `a/b/c/d` subdomains), and screen-space route click hit-testing.
- `src/scene/NavMap2D.tsx`: Retina HTML5 `<canvas>` renderer with bounded 240-entry tile cache, follow-car default centering, drag-to-pan, wheel zoom (`12..19`), click-on-route seek, route polyline, event pins, live directional car chevron, `Dark | Sat` toggle, `Re-center` button, and subtle attribution/offline badge.
- `src/scene/OvercookedViewport.tsx`: Renders `NavMap2D` over the viewport when `mapQuality === "2d"`, pauses WebGL render calls while keeping `MiniSpeedometer` and `GPS Signal Lost` overlay active.
- `src/components/ConfigurePopover.tsx`: Updates segmented control to `Map View` (`Full 3D | Lite 3D | 2D Nav`).
