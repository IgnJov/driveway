import type { ClipEntry } from '../types/ipc';

export interface ResolvedClipPosition {
  clipIndex: number;
  clip: ClipEntry;
  localTimeSec: number;
  remainingSec: number;
}

export function getTripTotalDuration(clips: ClipEntry[]): number {
  if (clips.length === 0) return 0;
  const last = clips[clips.length - 1];
  return Math.max(0, last.tripOffsetSec + last.durationSec);
}

/**
 * Resolves a continuous trip timestamp (0 .. tripDurationSec) to the owning
 * clip index, intra-clip local offset, and remaining duration.
 */
export function resolveClipAtTime(
  clips: ClipEntry[],
  tripTimeSec: number,
): ResolvedClipPosition | null {
  if (clips.length === 0) return null;

  const totalDuration = getTripTotalDuration(clips);
  const clamped = Number.isFinite(tripTimeSec)
    ? Math.max(0, Math.min(tripTimeSec, totalDuration))
    : 0;

  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const clipEnd = clip.tripOffsetSec + clip.durationSec;
    const isLast = i === clips.length - 1;
    if (clamped < clipEnd || isLast) {
      const localTimeSec = Math.max(0, Math.min(clamped - clip.tripOffsetSec, clip.durationSec));
      const remainingSec = Math.max(0, clip.durationSec - localTimeSec);
      return {
        clipIndex: i,
        clip,
        localTimeSec,
        remainingSec,
      };
    }
  }

  return null;
}

export function formatDuration(totalSec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Parses a local ISO-like timestamp (YYYY-MM-DDTHH:MM:SS) and adds offsetSec
 * without timezone conversion so DDPAI camera local time (WIB) is preserved.
 */
export function formatWibTime(startLocalIso: string, offsetSec: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/.exec(startLocalIso);
  if (!m) return formatDuration(offsetSec);

  const baseMs = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  );
  const shifted = new Date(baseMs + Math.round(offsetSec * 1000));
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  const ss = String(shifted.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss} WIB`;
}

export function formatTripClockLabel(startLocalIso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(startLocalIso);
  if (!m) return startLocalIso;
  return `${m[2]}/${m[3]} ${m[4]}:${m[5]}`;
}
