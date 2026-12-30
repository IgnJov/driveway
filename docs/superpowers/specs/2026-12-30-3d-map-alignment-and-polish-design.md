# 3D Map Alignment & Polish Design

**Date:** 2026-12-30  
**Scope:** Approach 1 (Precision Alignment + Live Road Context) + lightweight Approach 2 polish (brake-light flare, tunnel/night headlight flare, horizon fog fade).

## Root Causes Fixed

1. **Rigid global route ribbon shift:** `OvercookedViewport.tsx` previously shifted `activeRibbonGroup.position.x/z` by the car's instantaneous `snapOffset`, dragging the entire route sideways off other roads. Removed; the route ribbon stays anchored to true projected GPS coordinates while only the car snaps smoothly.
2. **Opposite-carriageway snapping on divided motorways:** `roadSnap.ts` used `Math.abs(fwd · dir)` for all road classes, allowing jumps onto oncoming carriageways on divided highways (e.g., Tol Jagorawi). For `motorway` and `motorway_link`, require `signedDot >= MIN_HEADING_COS` (same travel direction).
3. **Flat `Y = 0` car vs. elevated bridges/overpasses:** `osmDioramaBuilder.ts` elevates bridges/positive layers via `computeRoadElevationY`. The snapped road now returns smoothed `y` elevation so the car and camera target ride on top of elevated decks instead of clipping under them.
4. **Centerline vs. Indonesia LHT lane offset:** Wide two-way roads (`widthM >= 7.5`, non-motorway) now apply a left-hand lateral offset (`min(2.2, widthM * 0.22)`) so the car rides in the left lane instead of the divider/centerline. One-way motorway carriageways stay centered.

## Additions

- **Carriageway hysteresis:** Keeps `-2.0` score preference for the previously snapped `road.id` to avoid flickering between adjacent lanes or frontage roads.
- **Live Road Context HUD pill:** Bottom-right frosted pill showing snapped road name (or `"Unnamed Road"`), formatted road class (`Motorway`, `Primary`, etc.), and `Bridge`/`Tunnel` badge. Hidden in Overview mode and when no road is matched.
- **Click-on-route-ribbon seek:** Raycasts `activeRouteRibbon` and seeks to the nearest GPS sample timestamp.
- **Brake-light & tunnel headlight flares:** Additive rear brake glow meshes on deceleration; headlights and cones turn on in `sunset`, `night`, or `inTunnel`.
- **Horizon fog fade:** Tightened `MOOD_PALETTES` fog distances (`day: 140–440`, `sunset: 130–410`, `night: 120–400`). Disabled in `Lite` mode (`scene.fog = null`).
