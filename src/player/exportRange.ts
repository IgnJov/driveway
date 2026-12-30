export const MAX_EXPORT_DURATION_SEC = 300;
export const MIN_EXPORT_DURATION_SEC = 1;

export interface ExportRange {
  startSec: number;
  endSec: number;
}

function roundTenth(v: number): number {
  return Math.round(v * 10) / 10;
}

export function setExportRangeStart(
  range: ExportRange,
  nextStartSec: number,
  durationSec: number,
): ExportRange {
  const safeDur = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  if (safeDur <= 0) return { startSec: 0, endSec: 0 };

  const minSpan = Math.min(MIN_EXPORT_DURATION_SEC, safeDur);
  const rawStart = Number.isFinite(nextStartSec) ? nextStartSec : range.startSec;
  const start = Math.max(0, Math.min(Math.max(0, safeDur - minSpan), rawStart));
  let end = Number.isFinite(range.endSec) ? Math.min(safeDur, range.endSec) : safeDur;

  if (end < start + minSpan) {
    end = Math.min(safeDur, start + minSpan);
  }
  if (end - start > MAX_EXPORT_DURATION_SEC) {
    end = start + MAX_EXPORT_DURATION_SEC;
  }

  return {
    startSec: roundTenth(start),
    endSec: roundTenth(end),
  };
}

export function setExportRangeEnd(
  range: ExportRange,
  nextEndSec: number,
  durationSec: number,
): ExportRange {
  const safeDur = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  if (safeDur <= 0) return { startSec: 0, endSec: 0 };

  const minSpan = Math.min(MIN_EXPORT_DURATION_SEC, safeDur);
  const rawEnd = Number.isFinite(nextEndSec) ? nextEndSec : range.endSec;
  const end = Math.max(minSpan, Math.min(safeDur, rawEnd));
  let start = Number.isFinite(range.startSec) ? Math.max(0, range.startSec) : 0;

  if (start > end - minSpan) {
    start = Math.max(0, end - minSpan);
  }
  if (end - start > MAX_EXPORT_DURATION_SEC) {
    start = end - MAX_EXPORT_DURATION_SEC;
  }

  return {
    startSec: roundTenth(start),
    endSec: roundTenth(end),
  };
}

export function shiftExportRange(
  range: ExportRange,
  deltaSec: number,
  durationSec: number,
): ExportRange {
  const safeDur = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  if (safeDur <= 0) return { startSec: 0, endSec: 0 };

  const rawSpan = Number.isFinite(range.endSec - range.startSec)
    ? range.endSec - range.startSec
    : 0;
  const span = Math.max(0, Math.min(MAX_EXPORT_DURATION_SEC, Math.min(safeDur, rawSpan)));
  const maxStart = Math.max(0, safeDur - span);
  const safeDelta = Number.isFinite(deltaSec) ? deltaSec : 0;
  const start = Math.max(0, Math.min(maxStart, range.startSec + safeDelta));
  const end = Math.min(safeDur, start + span);

  return {
    startSec: roundTenth(start),
    endSec: roundTenth(end),
  };
}

export function clampExportRange(
  centerSec: number,
  beforeSec: number,
  afterSec: number,
  durationSec: number,
): { startSec: number; endSec: number } {
  const safeDur = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  const safeCenter = Math.max(0, Math.min(safeDur, Number.isFinite(centerSec) ? centerSec : 0));
  let startSec = Math.max(0, safeCenter - Math.max(0, beforeSec));
  let endSec = Math.min(safeDur, safeCenter + Math.max(0, afterSec));

  if (endSec - startSec > MAX_EXPORT_DURATION_SEC) {
    endSec = Math.min(safeDur, startSec + MAX_EXPORT_DURATION_SEC);
  }
  if (endSec <= startSec && safeDur > 0) {
    startSec = Math.max(0, safeDur - Math.min(safeDur, 5));
    endSec = safeDur;
  }

  return {
    startSec: Math.round(startSec * 10) / 10,
    endSec: Math.round(endSec * 10) / 10,
  };
}

export function buildDefaultExportFilename(
  tripIndex: number,
  startLocalIso: string | null,
  startSec: number,
  ext: 'mp4' | 'gpx',
): string {
  const tripNum = tripIndex + 1;
  let stamp = `${Math.max(0, Math.floor(startSec))}s`;
  if (startLocalIso) {
    const match = startLocalIso.match(/T(\d{2}):(\d{2}):(\d{2})/);
    if (match) {
      const baseSec =
        Number(match[1]) * 3600 +
        Number(match[2]) * 60 +
        Number(match[3]) +
        Math.max(0, Math.floor(startSec));
      const hh = String(Math.floor(baseSec / 3600) % 24).padStart(2, '0');
      const mm = String(Math.floor((baseSec % 3600) / 60)).padStart(2, '0');
      const ss = String(baseSec % 60).padStart(2, '0');
      stamp = `${hh}${mm}${ss}`;
    }
  }
  return `DriveWay_Trip${tripNum}_${stamp}.${ext}`;
}
