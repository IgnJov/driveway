export const MAX_SPEED_KMH = 140;

const MIN_ANGLE_DEG = -120;
const MAX_ANGLE_DEG = 120;
const SWEEP_DEG = MAX_ANGLE_DEG - MIN_ANGLE_DEG;

const CX = 60;
const CY = 62;
const RADIUS = 44;
const ARC_LENGTH = (2 * Math.PI * RADIUS * SWEEP_DEG) / 360;

const CARDINALS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;

export interface MiniSpeedometerProps {
  speedKmh: number;
  headingDeg: number;
  hasGps: boolean;
}

function clampSpeed(speedKmh: number): number {
  if (!Number.isFinite(speedKmh) || speedKmh <= 0) return 0;
  return Math.min(MAX_SPEED_KMH, speedKmh);
}

function normalizeHeading(headingDeg: number): number {
  if (!Number.isFinite(headingDeg)) return 0;
  return ((headingDeg % 360) + 360) % 360;
}

export function speedToNeedleAngleDeg(speedKmh: number): number {
  const clamped = clampSpeed(speedKmh);
  return MIN_ANGLE_DEG + (clamped / MAX_SPEED_KMH) * SWEEP_DEG;
}

export function speedToZoneColor(speedKmh: number): string {
  const clamped = clampSpeed(speedKmh);
  if (clamped < 15) return "#f59e0b";
  if (clamped < 45) return "#10b981";
  return "#ef4444";
}

export function headingToCardinal(headingDeg: number): string {
  const norm = normalizeHeading(headingDeg);
  const idx = Math.round(norm / 45) % 8;
  return CARDINALS[idx];
}

function polarToCartesian(angleDeg: number, r: number): { x: number; y: number } {
  // 0 deg = straight up (12 o'clock), -120 deg = 7 o'clock, +120 deg = 5 o'clock
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: CX + r * Math.cos(rad),
    y: CY + r * Math.sin(rad),
  };
}

const TRACK_START = polarToCartesian(MIN_ANGLE_DEG, RADIUS);
const TRACK_END = polarToCartesian(MAX_ANGLE_DEG, RADIUS);
const TRACK_PATH = `M ${TRACK_START.x.toFixed(2)} ${TRACK_START.y.toFixed(2)} A ${RADIUS} ${RADIUS} 0 1 1 ${TRACK_END.x.toFixed(2)} ${TRACK_END.y.toFixed(2)}`;

const TICK_MARKS = [0, 20, 40, 60, 80, 100, 120, 140].map((v) => {
  const angle = speedToNeedleAngleDeg(v);
  const inner = polarToCartesian(angle, RADIUS - 6);
  const outer = polarToCartesian(angle, RADIUS - 2);
  return { v, x1: inner.x, y1: inner.y, x2: outer.x, y2: outer.y };
});

export function MiniSpeedometer({
  speedKmh,
  headingDeg,
  hasGps,
}: MiniSpeedometerProps) {
  const clamped = hasGps ? clampSpeed(speedKmh) : 0;
  const angleDeg = hasGps ? speedToNeedleAngleDeg(clamped) : MIN_ANGLE_DEG;
  const zoneColor = speedToZoneColor(clamped);
  const dashOffset = hasGps
    ? ARC_LENGTH * (1 - clamped / MAX_SPEED_KMH)
    : ARC_LENGTH;
  const normHeading = normalizeHeading(headingDeg);
  const cardinal = headingToCardinal(normHeading);

  return (
    <div
      className={`pointer-events-none flex h-[108px] w-[116px] flex-col items-center justify-center rounded-2xl border border-white/10 bg-[#090b0f]/80 shadow-[0_12px_28px_rgba(0,0,0,0.55)] backdrop-blur-md transition-opacity duration-200 motion-reduce:transition-none ${
        hasGps ? "opacity-100" : "opacity-90"
      }`}
    >
      <svg
        viewBox="0 0 120 112"
        className="h-full w-full"
        role="img"
        aria-label={
          hasGps
            ? `Speed ${Math.round(clamped)} km/h, heading ${Math.round(normHeading)} degrees ${cardinal}`
            : "Speedometer: GPS signal lost"
        }
      >
        {/* Background 240° track arc */}
        <path
          d={TRACK_PATH}
          fill="none"
          stroke="#27272a"
          strokeWidth={7}
          strokeLinecap="round"
        />

        {/* Active speed color arc */}
        <path
          d={TRACK_PATH}
          fill="none"
          stroke={zoneColor}
          strokeWidth={7}
          strokeLinecap="round"
          strokeDasharray={ARC_LENGTH}
          strokeDashoffset={dashOffset}
          className="transition-[stroke-dashoffset,stroke] duration-150 ease-out motion-reduce:transition-none"
        />

        {/* Tick marks every 20 km/h */}
        {TICK_MARKS.map((t) => (
          <line
            key={t.v}
            x1={t.x1}
            y1={t.y1}
            x2={t.x2}
            y2={t.y2}
            stroke="#94a3b8"
            strokeWidth={t.v % 40 === 0 ? 1.5 : 1}
            strokeLinecap="round"
            opacity={0.7}
          />
        ))}

        {/* Animated needle */}
        <g
          className="transition-transform duration-150 ease-out motion-reduce:transition-none"
          style={{
            transform: `rotate(${angleDeg}deg)`,
            transformOrigin: `${CX}px ${CY}px`,
            transformBox: "view-box",
          }}
        >
          <line
            x1={CX}
            y1={CY}
            x2={CX}
            y2={24}
            stroke={hasGps ? "#fef3c7" : "#94a3b8"}
            strokeWidth={2.5}
            strokeLinecap="round"
          />
        </g>

        {/* Center hub */}
        <circle cx={CX} cy={CY} r={3.5} fill="#0f172a" stroke="#e2e8f0" strokeWidth={1.5} />

        {/* Digital km/h readout */}
        <text
          x={CX}
          y={84}
          textAnchor="middle"
          fill={hasGps ? "#f8fafc" : "#cbd5e1"}
          fontSize="19"
          fontWeight="700"
          style={{ fontVariantNumeric: "tabular-nums" }}
        >
          {hasGps ? Math.round(clamped) : "--"}
        </text>
        <text
          x={CX}
          y={94}
          textAnchor="middle"
          fill="#cbd5e1"
          fontSize="8.5"
          fontWeight="600"
          letterSpacing="0.8"
        >
          KM/H
        </text>
        <text
          x={CX}
          y={106}
          textAnchor="middle"
          fill={hasGps ? "#fde68a" : "#fda4af"}
          fontSize="10"
          fontWeight="600"
          style={{ fontVariantNumeric: "tabular-nums" }}
        >
          {hasGps ? `${Math.round(normHeading)}° ${cardinal}` : "NO GPS"}
        </text>
      </svg>
    </div>
  );
}
