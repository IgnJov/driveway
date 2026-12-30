# 3D Map Mini Speedometer Implementation Plan

> **For agentic workers (Gemini Helium Medium / Swarm):** Execute Task 1 (pure SVG `MiniSpeedometer` component + unit tests), then Task 2 (wire into `OvercookedViewport.tsx`), then Task 3 (full tests, release rebuild, atomic commits & live screen smoke test). Use PowerShell 5.1 syntax (`;`, never `&&`).

**Goal:** Add a 240° SVG radial mini speedometer (`0–140 km/h`, animated needle, ribbon-matched speed color arc, digital `km/h` readout, and tiny compass label) to the bottom-left of the 3D map viewport, auto-hidden in `Overview` mode and `Cinema` corner mini-map, and dimmed `"--"` when GPS is lost.

**Architecture:** `MiniSpeedometer.tsx` is a pure, dependency-free SVG React component with exported math/formatting helpers (`speedToNeedleAngleDeg`, `speedToZoneColor`, `headingToCardinal`) matching `speedToRibbonColor` thresholds (`<15` amber, `15–45` emerald, `45+` red). `OvercookedViewport.tsx` feeds rounded telemetry (`speedKmh`, `headingDeg`, `hasGps`) into React state only when the rounded integer speed, 5°-quantized heading, or `hasGps` changes—avoiding 60 fps React re-renders.

**Tech Stack:** React 19, TypeScript, Tailwind CSS, SVG, Vitest.

**Target Workspace:** `C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world`

---

## Global Constraints

- Keep `VideoStage.tsx` existing bottom-left speed pill untouched.
- Zero new npm dependencies (pure inline SVG + CSS transitions).
- `MiniSpeedometer` MUST be `pointer-events-none` so it never blocks orbit drag/zoom on the 3D canvas.
- Preserve all existing passing Rust (`17 passed`) and Vitest (`26 passed`) tests.

## Review Focus

1. **Speed clamping & NaN/negative inputs:** Negative speeds, `NaN`, `Infinity`, and speeds `> 140 km/h` MUST clamp safely to `0..140` (`-120°..+120°`) without producing `NaN` SVG transforms — pinned by `test_speed_to_needle_angle_clamps_bounds` (Task 1).
2. **Cardinal compass wrap-around:** Headings `< 0°`, `>= 360°`, and `355°` MUST normalize cleanly (`355° -> "N"`, `271° -> "W"`, `-90° -> "W"`) — pinned by `test_heading_to_cardinal_normalizes_angles` (Task 1).
3. **GPS Lost state:** When `hasGps === false`, the gauge MUST display `"--"` (never stale last speed), park the needle at `0 km/h` (`-120°`), and render dimmed — pinned by `test_mini_speedometer_gps_lost_renders_dimmed_dash` (Task 1).
4. **Auto-hide in Overview & Cinema corner mini-map:** `OvercookedViewport` MUST NOT render `MiniSpeedometer` when `settings.cameraMode === "overview"` or `settings.layout === "cinema"` (and MUST hide when `tripDetail === null`).

---

## Task 1 (`mini-speedo-ui`): Create `MiniSpeedometer.tsx` & Unit Tests

**Files:**
- Create: `src/components/MiniSpeedometer.tsx`
- Create: `src/components/MiniSpeedometer.test.ts`

**Interfaces:**
- Produces:
  - `MAX_SPEED_KMH = 140`
  - `speedToNeedleAngleDeg(speedKmh: number): number` — maps clamped `0..140` linearly to `-120..+120` degrees (`0°` is straight up).
  - `speedToZoneColor(speedKmh: number): string` — returns `"#f59e0b"` (`< 15`), `"#10b981"` (`< 45`), `"#ef4444"` (`>= 45`).
  - `headingToCardinal(headingDeg: number): string` — normalizes angle modulo 360 into 8-point compass (`N`, `NE`, `E`, `SE`, `S`, `SW`, `W`, `NW`).
  - `MiniSpeedometerProps`: `{ speedKmh: number; headingDeg: number; hasGps: boolean }`
  - `export function MiniSpeedometer(props: MiniSpeedometerProps): JSX.Element`

- [ ] **Step 1: Write unit tests in `src/components/MiniSpeedometer.test.ts`**

Test:
- `test_speed_to_needle_angle_clamps_bounds`: `0 -> -120`, `70 -> 0`, `140 -> 120`, `-10 -> -120`, `220 -> 120`, `NaN -> -120`.
- `test_speed_to_zone_color_matches_ribbon_thresholds`: `0 -> "#f59e0b"`, `14.9 -> "#f59e0b"`, `15 -> "#10b981"`, `44.9 -> "#10b981"`, `45 -> "#ef4444"`, `100 -> "#ef4444"`.
- `test_heading_to_cardinal_normalizes_angles`: `0 -> "N"`, `355 -> "N"`, `90 -> "E"`, `271 -> "W"`, `-90 -> "W"`, `405 -> "NE"`.
- `test_mini_speedometer_gps_lost_renders_dimmed_dash`: render `MiniSpeedometer` via `react-dom/server` (`renderToStaticMarkup`) with `hasGps: false, speedKmh: 82, headingDeg: 271` -> assert output contains `>--<`, does NOT contain `>82<`, and includes `opacity-50` (or dimmed class); render with `hasGps: true, speedKmh: 74, headingDeg: 271` -> assert output contains `>74<` and `271° W`.

- [ ] **Step 2: Implement `src/components/MiniSpeedometer.tsx`**

Design details:
- Compact circular/rounded-2xl frosted dark glass container (`w-[116px] h-[108px] rounded-2xl bg-slate-900/80 border border-white/15 backdrop-blur-sm shadow-xl`).
- `svg` (`viewBox="0 0 120 112"`):
  - Background 240° track arc (center `(60, 62)`, radius `44`, start `-120°`, end `+120°`, stroke `#334155`, strokeWidth `7`, `strokeLinecap="round"`).
  - Active colored speed arc using `strokeDasharray` / `strokeDashoffset` proportional to `clampedSpeed / 140`, colored with `speedToZoneColor(clampedSpeed)` (hidden or 0-length when `!hasGps`), smooth `transition-[stroke-dashoffset,stroke] duration-150`.
  - Subtle tick marks every `20 km/h` (`0, 20, 40, 60, 80, 100, 120, 140`).
  - Animated needle (`<line>` from `(60, 62)` to `(60, 24)` rotated around `(60, 62)` by `angleDeg`, `transition-transform duration-150 ease-out`) + tiny center hub circle.
  - Center digital readout: large crisp monospace integer (`Math.round(clampedSpeed)` or `"--"` when `!hasGps`), `"KM/H"` tiny uppercase label, and below it `"{Math.round(normHeading)}° {cardinal}"` (or `"NO GPS"` when `!hasGps`).

- [ ] **Step 3: Verify Task 1**

Run: `cd C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world; npx.cmd vitest run src/components/MiniSpeedometer.test.ts; npx.cmd tsc --noEmit`

---

## Task 2 (`mini-speedo-wire`): Wire `MiniSpeedometer` into `OvercookedViewport.tsx`

**Files:**
- Modify: `src/scene/OvercookedViewport.tsx`

**Interfaces:**
- Consumes: `MiniSpeedometer` from `../components/MiniSpeedometer`.
- Produces: Bottom-left `MiniSpeedometer` overlay inside `OvercookedViewport` when `tripDetail !== null && settings.cameraMode !== "overview" && settings.layout !== "cinema"`.

- [ ] **Step 1: Add quantized HUD telemetry state in `OvercookedViewport.tsx`**

- Add state:
  ```ts
  const [speedoHud, setSpeedoHud] = useState<{
    speedKmh: number;
    headingDeg: number;
    hasGps: boolean;
  }>({ speedKmh: 0, headingDeg: 0, hasGps: false });
  ```
- Inside the animation loop where `rawPose` is computed (`sampleCarTelemetry`):
  - Compute `roundedSpeed = Math.round(rawPose.speedKmh)`, `headingDeg = ((Math.round((rawPose.headingRad * 180) / Math.PI) % 360) + 360) % 360` (quantized to nearest `2°` or `1°`).
  - Update `setSpeedoHud` ONLY if `prev.hasGps !== rawPose.hasGps || prev.speedKmh !== roundedSpeed || Math.abs(prev.headingDeg - headingDeg) >= 2` so steady/parked playback triggers 0 React re-renders.
- Render in JSX (bottom-left, `pointer-events-none absolute bottom-3 left-3 z-10`):
  ```tsx
  {tripDetail &&
    settings.cameraMode !== "overview" &&
    settings.layout !== "cinema" && (
      <div className="pointer-events-none absolute bottom-3 left-3 z-10">
        <MiniSpeedometer
          speedKmh={speedoHud.speedKmh}
          headingDeg={speedoHud.headingDeg}
          hasGps={speedoHud.hasGps}
        />
      </div>
    )}
  ```

- [ ] **Step 2: Verify Task 2**

Run: `cd C:\Users\jovan\.gemini\antigravity\scratch\ddpai-drive-world; npx.cmd vitest run src/scene/; npx.cmd tsc --noEmit`

---

## Task 3 (`mini-speedo-verify`): Full Tests, Atomic Commits, Release Rebuild & Live Smoke Test

- [ ] **Step 1: Run full test suites & standalone release rebuild**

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

- [ ] **Step 2: Commit atomically**

```powershell
git add docs/superpowers/plans/2026-12-30-mini-speedometer-plan.md src/components/MiniSpeedometer.tsx src/components/MiniSpeedometer.test.ts; git commit -m "feat(ui): add 240-deg SVG MiniSpeedometer component with unit tests"
git add src/scene/OvercookedViewport.tsx; git commit -m "feat(3d): mount MiniSpeedometer HUD in bottom-left of 3D map viewport"
```

- [ ] **Step 3: Live DPI-aware smoke test against `D:\DCIM`**

Launch `src-tauri\target\release\ddpai-drive-world.exe`, wait 18s, capture DPI-aware screenshot `C:\Users\jovan\.gemini\antigravity\brain\a2a81ee9-198c-441e-b632-3a81d99ea12d\smoke_test_speedo.png`, inspect via `read_file` to verify the mini speedometer sits cleanly in the bottom-left of the 3D map with zero overlap, then stop `ddpai-drive-world.exe` so no orphan `ffmpeg.exe` remains.
