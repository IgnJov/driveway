import { describe, it, expect, vi } from 'vitest';
import { DualPlayerEngine, type VideoLike } from './DualPlayerEngine';
import type { TripDetail } from '../types/ipc';

interface MockVideo extends VideoLike {
  loadCalls: number;
  playCalls: number;
  pauseCalls: number;
  emit: (event: string) => void;
  setSeekableEnd: (endSec: number | null) => void;
}

function createMockVideo(): MockVideo {
  const listeners = new Map<string, Set<() => void>>();
  let seekableEnd: number | null = null;
  let paused = true;

  const video: MockVideo = {
    src: '',
    currentTime: 0,
    playbackRate: 1,
    muted: false,
    get paused() {
      return paused;
    },
    ended: false,
    readyState: 4,
    videoWidth: 1920,
    videoHeight: 1080,
    loadCalls: 0,
    playCalls: 0,
    pauseCalls: 0,
    seekable: {
      get length() {
        return seekableEnd === null ? 0 : 1;
      },
      start: () => 0,
      end: () => seekableEnd ?? 0,
    },
    load() {
      this.loadCalls += 1;
    },
    play() {
      paused = false;
      this.playCalls += 1;
      return Promise.resolve();
    },
    pause() {
      paused = true;
      this.pauseCalls += 1;
    },
    addEventListener(type: string, handler: () => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(handler);
    },
    removeEventListener(type: string, handler: () => void) {
      listeners.get(type)?.delete(handler);
    },
    emit(type: string) {
      for (const h of listeners.get(type) ?? []) h();
    },
    setSeekableEnd(endSec: number | null) {
      seekableEnd = endSec;
    },
  };

  return video;
}

function makeTripDetail(): TripDetail {
  return {
    summary: {
      id: 'trip-1',
      index: 0,
      startLocalIso: '2026-12-28T22:24:00',
      endLocalIso: '2026-12-28T22:26:29',
      durationSec: 149.5,
      distanceKm: 1.4,
      maxSpeedKmh: 52,
      clipCount: 3,
      hasGps: true,
      overviewPath: [],
    },
    clips: [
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
        rearRelPath: '200video/rear/20261228222559_0030_A.mp4',
        startLocalIso: '2026-12-28T22:25:59',
        tripOffsetSec: 119.5,
        durationSec: 30.0,
        hasGps: true,
      },
    ],
    gpsSamples: [],
    gsensorSamples: [],
    medianGravity: 1183,
    eventPins: [],
  };
}

const BASE_URL = 'http://127.0.0.1:45678';
const TOKEN = 'tok-123';

describe('DualPlayerEngine', () => {
  it('test_dual_player_preloads_next_clip_within_4s_and_swaps_on_ended', () => {
    const frontA = createMockVideo();
    const frontB = createMockVideo();
    const rearA = createMockVideo();
    const rearB = createMockVideo();

    const engine = new DualPlayerEngine({ frontA, frontB, rearA, rearB });
    engine.loadTrip(makeTripDetail(), BASE_URL, TOKEN);
    engine.play();

    expect(frontA.src).toBe(`${BASE_URL}/${TOKEN}/stream/200video/front/20261228222400_0060.mp4?start=0.00`);
    expect(rearA.src).toBe(`${BASE_URL}/${TOKEN}/stream/200video/rear/20261228222400_0060_A.mp4?start=0.00`);
    expect(frontB.src).toBe('');
    expect(engine.getState().activeFrontSlot).toBe('A');

    // Advance active front clip to remaining = 3.5s
    frontA.currentTime = 56.5;
    rearA.currentTime = 56.5;
    engine.tick();

    expect(frontB.src).toBe(`${BASE_URL}/${TOKEN}/stream/200video/front/20261228222500_0060.mp4?start=0.00`);
    expect(frontB.loadCalls).toBe(1);
    expect(rearB.src).toBe(`${BASE_URL}/${TOKEN}/stream/200video/rear/20261228222500_0060_A.mp4?start=0.00`);
    expect(rearB.loadCalls).toBe(1);
    expect(engine.getState().preloadedClipIndex).toBe(1);

    // Trigger ended on frontA -> atomic swap to B (clip 1)
    frontA.emit('ended');

    const state = engine.getState();
    expect(state.activeFrontSlot).toBe('B');
    expect(state.activeRearSlot).toBe('B');
    expect(state.activeClipIndex).toBe(1);
    expect(state.frontStreamStartSec).toBe(0);
    expect(frontB.playCalls).toBeGreaterThanOrEqual(1);
    expect(rearB.playCalls).toBeGreaterThanOrEqual(1);
    expect(frontA.paused).toBe(true);
    expect(rearA.paused).toBe(true);
  });

  it('test_dual_player_pauses_rear_at_4x_and_seeks_across_clips', () => {
    const frontA = createMockVideo();
    const frontB = createMockVideo();
    const rearA = createMockVideo();
    const rearB = createMockVideo();

    const engine = new DualPlayerEngine({ frontA, frontB, rearA, rearB });
    engine.loadTrip(makeTripDetail(), BASE_URL, TOKEN);
    engine.play();

    // Switch to 4x speed
    engine.setSpeed(4);
    const speedState = engine.getState();
    expect(speedState.speed).toBe(4);
    expect(speedState.rearPausedForSpeed).toBe(true);
    expect(rearA.paused).toBe(true);
    expect(frontA.muted).toBe(true);
    expect(frontA.playbackRate).toBe(4);

    // Seek across clip boundary to clip 2 at t = 125.0 (local 5.5s)
    engine.seek(125.0);
    const seekState = engine.getState();
    expect(seekState.activeClipIndex).toBe(2);
    expect(seekState.activeClipId).toBe('c2');
    expect(seekState.currentTimeSec).toBeCloseTo(125.0, 2);
    expect(seekState.frontStreamStartSec).toBeCloseTo(5.5, 2);
    expect(frontA.src).toBe(`${BASE_URL}/${TOKEN}/stream/200video/front/20261228222559_0030.mp4?start=5.50`);
    expect(frontA.currentTime).toBe(0);
    // Rear stays paused at 4x
    expect(rearA.paused).toBe(true);

    // Returning to 2x unmutes and resumes rear
    engine.setSpeed(2);
    expect(engine.getState().rearPausedForSpeed).toBe(false);
    expect(frontA.muted).toBe(false);
    expect(rearA.src).toContain('/stream/200video/rear/20261228222559_0030_A.mp4?start=5.50');
    expect(rearA.paused).toBe(false);
  });

  it('test_dual_player_corrects_rear_drift_over_150ms', () => {
    const frontA = createMockVideo();
    const frontB = createMockVideo();
    const rearA = createMockVideo();
    const rearB = createMockVideo();

    const engine = new DualPlayerEngine({ frontA, frontB, rearA, rearB });
    engine.loadTrip(makeTripDetail(), BASE_URL, TOKEN);
    engine.play();

    // Case 1: Live non-seekable fMP4 pipe reloads ?start= when drift > 0.15s
    frontA.currentTime = 10.0;
    rearA.currentTime = 9.75; // 0.25s behind
    const loadsBefore = rearA.loadCalls;
    engine.tick();

    expect(rearA.loadCalls).toBe(loadsBefore + 1);
    expect(rearA.src).toBe(`${BASE_URL}/${TOKEN}/stream/200video/rear/20261228222400_0060_A.mp4?start=10.00`);
    expect(engine.getState().rearStreamStartSec).toBeCloseTo(10.0, 2);

    // Case 2: When seekable covers the target range, nudge currentTime directly without reload
    frontA.currentTime = 15.0; // effectiveFrontLocal = 15.0
    rearA.currentTime = 4.5;   // effectiveRearLocal = 10.0 + 4.5 = 14.5 (0.5s behind)
    rearA.setSeekableEnd(10.0);
    const loadsBeforeNudge = rearA.loadCalls;
    engine.tick();

    expect(rearA.loadCalls).toBe(loadsBeforeNudge);
    expect(rearA.currentTime).toBeCloseTo(5.0, 2); // 15.0 - 10.0
  });

  it('surfaces mediaDisconnected on video error and clears rear when disabled', () => {
    const frontA = createMockVideo();
    const frontB = createMockVideo();
    const rearA = createMockVideo();
    const rearB = createMockVideo();

    const engine = new DualPlayerEngine({ frontA, frontB, rearA, rearB });
    const listener = vi.fn();
    engine.subscribe(listener);

    engine.loadTrip(makeTripDetail(), BASE_URL, TOKEN);
    engine.setRearEnabled(false);
    expect(rearA.paused).toBe(true);
    expect(rearA.src).toBe('');
    expect(rearB.src).toBe('');

    frontA.emit('error');
    expect(engine.getState().mediaDisconnected).toBe(true);
    expect(listener).toHaveBeenCalled();
  });
});
