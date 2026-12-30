import { describe, it, expect } from 'vitest';
import { resolveClipAtTime } from './tripClock';
import type { ClipEntry } from '../types/ipc';

function makeClips(): ClipEntry[] {
  return [
    {
      id: 'c0',
      frontRelPath: '200video/front/20261228222400_0060.mp4',
      rearRelPath: '200video/rear/20261228222400_0060_A.mp4',
      startLocalIso: '2026-12-28T22:24:00',
      tripOffsetSec: 0,
      durationSec: 60.0,
      hasGps: true,
    },
    {
      id: 'c1',
      frontRelPath: '200video/front/20261228222500_0060.mp4',
      rearRelPath: '200video/rear/20261228222500_0060_A.mp4',
      startLocalIso: '2026-12-28T22:25:00',
      tripOffsetSec: 60.0,
      durationSec: 59.5,
      hasGps: true,
    },
    {
      id: 'c2',
      frontRelPath: '200video/front/20261228222559_0030.mp4',
      rearRelPath: null,
      startLocalIso: '2026-12-28T22:25:59',
      tripOffsetSec: 119.5,
      durationSec: 30.0,
      hasGps: true,
    },
  ];
}

describe('tripClock', () => {
  it('test_resolve_clip_at_time_across_boundaries', () => {
    const clips = makeClips();

    // Empty returns null
    expect(resolveClipAtTime([], 0)).toBeNull();

    // Start of clip 0
    const r0 = resolveClipAtTime(clips, 0);
    expect(r0).not.toBeNull();
    expect(r0!.clipIndex).toBe(0);
    expect(r0!.clip.id).toBe('c0');
    expect(r0!.localTimeSec).toBeCloseTo(0, 5);
    expect(r0!.remainingSec).toBeCloseTo(60.0, 5);

    // Exact boundary at t=60.0 enters clip 1 at local=0
    const r1 = resolveClipAtTime(clips, 60.0);
    expect(r1!.clipIndex).toBe(1);
    expect(r1!.clip.id).toBe('c1');
    expect(r1!.localTimeSec).toBeCloseTo(0, 5);
    expect(r1!.remainingSec).toBeCloseTo(59.5, 5);

    // Mid clip 2 at t=125.0 -> 125.0 - 119.5 = 5.5
    const r2 = resolveClipAtTime(clips, 125.0);
    expect(r2!.clipIndex).toBe(2);
    expect(r2!.clip.id).toBe('c2');
    expect(r2!.localTimeSec).toBeCloseTo(5.5, 5);
    expect(r2!.remainingSec).toBeCloseTo(24.5, 5);

    // Out-of-bounds past end clamps to clip 2 end
    const rEnd = resolveClipAtTime(clips, 999);
    expect(rEnd!.clipIndex).toBe(2);
    expect(rEnd!.clip.id).toBe('c2');
    expect(rEnd!.localTimeSec).toBeCloseTo(30.0, 5);
    expect(rEnd!.remainingSec).toBeCloseTo(0, 5);

    // Negative time clamps to clip 0 start
    const rNeg = resolveClipAtTime(clips, -10);
    expect(rNeg!.clipIndex).toBe(0);
    expect(rNeg!.localTimeSec).toBeCloseTo(0, 5);
  });
});
