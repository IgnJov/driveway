import type { ClipEntry, TripDetail } from '../types/ipc';
import { getTripTotalDuration, resolveClipAtTime } from './tripClock';

export type PlaybackSpeed = 0.5 | 1 | 2 | 4 | 8;
export type StreamQuality = '1080p' | 'source';

export const PLAYBACK_SPEEDS: PlaybackSpeed[] = [0.5, 1, 2, 4, 8];

export const PRELOAD_LOOKAHEAD_SEC = 8.0;
export const SWAP_THRESHOLD_SEC = 0.08;
export const REAR_DRIFT_THRESHOLD_SEC = 0.45;
export const REAR_PAUSE_SPEED_THRESHOLD = 4;

export interface VideoSeekableRange {
  readonly length: number;
  start(index: number): number;
  end(index: number): number;
}

export interface VideoLike {
  src: string;
  currentTime: number;
  playbackRate: number;
  muted: boolean;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly readyState: number;
  readonly videoWidth: number;
  readonly videoHeight: number;
  readonly seekable?: VideoSeekableRange;
  load(): void;
  play(): Promise<void> | void;
  pause(): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface DualPlayerSlots {
  frontA: VideoLike;
  frontB: VideoLike;
  rearA: VideoLike;
  rearB: VideoLike;
}

export interface PlayerState {
  tripId: string | null;
  tripDurationSec: number;
  currentTimeSec: number;
  playing: boolean;
  speed: PlaybackSpeed;
  swapped: boolean;
  rearEnabled: boolean;
  rearPausedForSpeed: boolean;
  mediaDisconnected: boolean;
  activeClipIndex: number;
  clipCount: number;
  activeClipId: string | null;
  activeFrontSlot: 'A' | 'B';
  activeRearSlot: 'A' | 'B';
  frontStreamStartSec: number;
  rearStreamStartSec: number;
  preloadedClipIndex: number | null;
  errorMessage: string | null;
  frontBuffering: boolean;
  rearBuffering: boolean;
  hasRearClip: boolean;
  streamQuality: StreamQuality;
}

type StateListener = (state: PlayerState) => void;

export function buildStreamUrl(
  mediaBaseUrl: string,
  mediaToken: string,
  relPath: string,
  startSec = 0,
  maxHeight?: number,
): string {
  const base = mediaBaseUrl.replace(/\/+$/, '');
  const cleanPath = relPath.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
  const clampedStart = Math.max(0, Number.isFinite(startSec) ? startSec : 0);
  const heightParam =
    maxHeight !== undefined && Number.isFinite(maxHeight) && maxHeight > 0
      ? `&height=${Math.round(maxHeight)}`
      : '';
  return `${base}/${mediaToken}/stream/${cleanPath}?start=${clampedStart.toFixed(2)}${heightParam}`;
}

export function buildMediaUrl(
  mediaBaseUrl: string,
  mediaToken: string,
  relPath: string,
): string {
  const base = mediaBaseUrl.replace(/\/+$/, '');
  const cleanPath = relPath.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
  return `${base}/${mediaToken}/media/${cleanPath}`;
}

export class DualPlayerEngine {
  private readonly slots: DualPlayerSlots;
  private readonly listeners = new Set<StateListener>();
  private readonly cleanups: Array<() => void> = [];

  private detail: TripDetail | null = null;
  private mediaBaseUrl = '';
  private mediaToken = '';

  private frontActiveSlot: 'A' | 'B' = 'A';
  private rearActiveSlot: 'A' | 'B' = 'A';
  private frontStreamStartSec = 0;
  private rearStreamStartSec = 0;
  private activeClipIndex = 0;
  private preloadedClipIndex: number | null = null;
  private currentTimeSec = 0;
  private tripDurationSec = 0;
  private playing = false;
  private speed: PlaybackSpeed = 1;
  private swapped = false;
  private streamQuality: StreamQuality = '1080p';
  private rearEnabled = true;
  private rearPausedForSpeed = false;
  private mediaDisconnected = false;
  private errorMessage: string | null = null;
  private swapping = false;
  private frontBuffering = false;
  private rearBuffering = false;

  constructor(slots: DualPlayerSlots) {
    this.slots = slots;
    this.bindVideoEvents('front', 'A', slots.frontA);
    this.bindVideoEvents('front', 'B', slots.frontB);
    this.bindVideoEvents('rear', 'A', slots.rearA);
    this.bindVideoEvents('rear', 'B', slots.rearB);
  }

  private bindVideoEvents(channel: 'front' | 'rear', slot: 'A' | 'B', video: VideoLike): void {
    const onEnded = () => {
      if (channel !== 'front' || slot !== this.frontActiveSlot) return;
      this.swapToNextClip();
    };
    const onTimeUpdate = () => {
      if (channel !== 'front' || slot !== this.frontActiveSlot) return;
      this.tick();
    };
    const onError = () => {
      const isActiveFront = channel === 'front' && slot === this.frontActiveSlot;
      const isActiveRear =
        channel === 'rear' &&
        slot === this.rearActiveSlot &&
        this.rearEnabled &&
        !this.rearPausedForSpeed;
      if (!isActiveFront && !isActiveRear) return;
      const mediaErr = (video as unknown as { error?: { code?: number; message?: string } | null }).error;
      // Clearing an idle <video> slot in WebView2 fires an async empty-src error; ignore it.
      if (mediaErr?.message?.includes('Empty src attribute')) return;
      if (!video.src) return;

      this.mediaDisconnected = true;
      const detailMsg = mediaErr?.message || (mediaErr?.code ? `code ${mediaErr.code}` : '');
      this.errorMessage = detailMsg
        ? `Video stream failed (${detailMsg}). Check SD card and FFmpeg.`
        : 'SD card disconnected or video stream failed.';
      this.playing = false;
      this.frontBuffering = false;
      this.rearBuffering = false;
      this.pauseAll();
      this.emit();
    };
    const onWaiting = () => {
      if (channel === 'front' && slot === this.frontActiveSlot && video.src) {
        if (!this.frontBuffering) {
          this.frontBuffering = true;
          this.emit();
        }
      } else if (
        channel === 'rear' &&
        slot === this.rearActiveSlot &&
        this.rearEnabled &&
        !this.rearPausedForSpeed &&
        video.src
      ) {
        if (!this.rearBuffering) {
          this.rearBuffering = true;
          this.emit();
        }
      }
    };
    const onReady = () => {
      if (channel === 'front' && slot === this.frontActiveSlot) {
        if (this.frontBuffering) {
          this.frontBuffering = false;
          this.emit();
        }
      } else if (channel === 'rear' && slot === this.rearActiveSlot) {
        if (this.rearBuffering) {
          this.rearBuffering = false;
          this.emit();
        }
      }
    };

    video.addEventListener('ended', onEnded);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('error', onError);
    video.addEventListener('loadstart', onWaiting);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('stalled', onWaiting);
    video.addEventListener('loadeddata', onReady);
    video.addEventListener('canplay', onReady);
    video.addEventListener('playing', onReady);

    this.cleanups.push(() => {
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('error', onError);
      video.removeEventListener('loadstart', onWaiting);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('stalled', onWaiting);
      video.removeEventListener('loadeddata', onReady);
      video.removeEventListener('canplay', onReady);
      video.removeEventListener('playing', onReady);
    });
  }

  private getActiveFront(): VideoLike {
    return this.frontActiveSlot === 'A' ? this.slots.frontA : this.slots.frontB;
  }

  private getStandbyFront(): VideoLike {
    return this.frontActiveSlot === 'A' ? this.slots.frontB : this.slots.frontA;
  }

  private getActiveRear(): VideoLike {
    return this.rearActiveSlot === 'A' ? this.slots.rearA : this.slots.rearB;
  }

  private getStandbyRear(): VideoLike {
    return this.rearActiveSlot === 'A' ? this.slots.rearB : this.slots.rearA;
  }

  private getClip(index: number): ClipEntry | null {
    if (!this.detail || index < 0 || index >= this.detail.clips.length) return null;
    return this.detail.clips[index];
  }

  private safePlay(video: VideoLike): void {
    try {
      const res = video.play();
      if (res && typeof (res as Promise<void>).catch === 'function') {
        (res as Promise<void>).catch(() => {
          // Ignore autoplay/abort errors during rapid scrubbing or slot swaps
        });
      }
    } catch {
      // Ignore synchronous play rejection
    }
  }

  private pauseAll(): void {
    this.slots.frontA.pause();
    this.slots.frontB.pause();
    this.slots.rearA.pause();
    this.slots.rearB.pause();
  }

  private applyRateAndMute(): void {
    const muteFront = this.speed >= REAR_PAUSE_SPEED_THRESHOLD;
    for (const v of [this.slots.frontA, this.slots.frontB]) {
      v.playbackRate = this.speed;
      v.muted = muteFront;
    }
    for (const v of [this.slots.rearA, this.slots.rearB]) {
      v.playbackRate = this.speed;
      v.muted = true;
    }
  }

  private getChannelMaxHeight(channel: 'front' | 'rear'): number | undefined {
    const isHero = channel === 'front' ? !this.swapped : this.swapped;
    if (!isHero) return 360;
    return this.streamQuality === '1080p' ? 1080 : undefined;
  }

  private loadStream(
    video: VideoLike,
    relPath: string,
    startSec: number,
    maxHeight?: number,
  ): void {
    const url = buildStreamUrl(this.mediaBaseUrl, this.mediaToken, relPath, startSec, maxHeight);
    video.src = url;
    video.currentTime = 0;
    video.load();
  }

  private clearVideoElement(video: VideoLike): void {
    video.pause();
    const domVideo = video as unknown as { removeAttribute?: (name: string) => void };
    if (typeof domVideo.removeAttribute === 'function') {
      domVideo.removeAttribute('src');
    } else {
      video.src = '';
    }
  }

  private clearStandbySlots(): void {
    this.clearVideoElement(this.getStandbyFront());
    this.clearVideoElement(this.getStandbyRear());
    this.preloadedClipIndex = null;
  }

  private canRearPlay(clip: ClipEntry | null): clip is ClipEntry & { rearRelPath: string } {
    return Boolean(this.rearEnabled && !this.rearPausedForSpeed && clip && clip.rearRelPath);
  }

  private effectiveFrontLocalTime(): number {
    const front = this.getActiveFront();
    const raw = Number.isFinite(front.currentTime) ? front.currentTime : 0;
    return Math.max(0, this.frontStreamStartSec + raw);
  }

  private effectiveRearLocalTime(): number {
    const rear = this.getActiveRear();
    const raw = Number.isFinite(rear.currentTime) ? rear.currentTime : 0;
    return Math.max(0, this.rearStreamStartSec + raw);
  }

  public getState(): PlayerState {
    const clip = this.getClip(this.activeClipIndex);
    return {
      tripId: this.detail?.summary.id ?? null,
      tripDurationSec: this.tripDurationSec,
      currentTimeSec: this.currentTimeSec,
      playing: this.playing,
      speed: this.speed,
      swapped: this.swapped,
      rearEnabled: this.rearEnabled,
      rearPausedForSpeed: this.rearPausedForSpeed,
      mediaDisconnected: this.mediaDisconnected,
      activeClipIndex: this.activeClipIndex,
      clipCount: this.detail?.clips.length ?? 0,
      activeClipId: clip?.id ?? null,
      activeFrontSlot: this.frontActiveSlot,
      activeRearSlot: this.rearActiveSlot,
      frontStreamStartSec: this.frontStreamStartSec,
      rearStreamStartSec: this.rearStreamStartSec,
      preloadedClipIndex: this.preloadedClipIndex,
      errorMessage: this.errorMessage,
      frontBuffering: this.frontBuffering,
      rearBuffering: this.rearBuffering,
      hasRearClip: Boolean(clip?.rearRelPath),
      streamQuality: this.streamQuality,
    };
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  public loadTrip(detail: TripDetail, mediaBaseUrl: string, mediaToken: string): void {
    this.pauseAll();
    this.detail = detail;
    this.mediaBaseUrl = mediaBaseUrl;
    this.mediaToken = mediaToken;
    this.tripDurationSec = getTripTotalDuration(detail.clips);
    this.frontActiveSlot = 'A';
    this.rearActiveSlot = 'A';
    this.frontStreamStartSec = 0;
    this.rearStreamStartSec = 0;
    this.activeClipIndex = 0;
    this.currentTimeSec = 0;
    this.playing = false;
    this.mediaDisconnected = false;
    this.errorMessage = null;
    this.preloadedClipIndex = null;

    // Clear standby and active buffers safely without triggering empty-src errors
    this.clearVideoElement(this.slots.frontB);
    this.clearVideoElement(this.slots.rearB);
    this.clearVideoElement(this.slots.frontA);
    this.clearVideoElement(this.slots.rearA);

    const resolved = resolveClipAtTime(detail.clips, 0);
    if (resolved) {
      this.activeClipIndex = resolved.clipIndex;
      this.frontStreamStartSec = resolved.localTimeSec;
      this.rearStreamStartSec = resolved.localTimeSec;

      this.loadStream(
        this.getActiveFront(),
        resolved.clip.frontRelPath,
        resolved.localTimeSec,
        this.getChannelMaxHeight('front'),
      );
      this.frontBuffering = true;
      if (this.canRearPlay(resolved.clip)) {
        this.loadStream(
          this.getActiveRear(),
          resolved.clip.rearRelPath,
          resolved.localTimeSec,
          this.getChannelMaxHeight('rear'),
        );
        this.rearBuffering = true;
      } else {
        this.rearBuffering = false;
      }
    }

    this.applyRateAndMute();
    this.emit();
  }

  public play(): void {
    const clip = this.getClip(this.activeClipIndex);
    if (!clip) return;

    this.playing = true;
    this.applyRateAndMute();
    this.safePlay(this.getActiveFront());

    if (this.canRearPlay(clip)) {
      const rear = this.getActiveRear();
      if (!rear.src) {
        const local = this.effectiveFrontLocalTime();
        this.rearStreamStartSec = local;
        this.loadStream(rear, clip.rearRelPath, local, this.getChannelMaxHeight('rear'));
      }
      this.safePlay(rear);
    }

    this.emit();
  }

  public pause(): void {
    this.playing = false;
    this.getActiveFront().pause();
    this.getActiveRear().pause();
    this.emit();
  }

  public seek(tripTimeSec: number): void {
    if (!this.detail || this.detail.clips.length === 0) return;

    const resolved = resolveClipAtTime(this.detail.clips, tripTimeSec);
    if (!resolved) return;

    this.mediaDisconnected = false;
    this.errorMessage = null;
    this.activeClipIndex = resolved.clipIndex;
    this.currentTimeSec = resolved.clip.tripOffsetSec + resolved.localTimeSec;
    this.frontStreamStartSec = resolved.localTimeSec;
    this.rearStreamStartSec = resolved.localTimeSec;

    this.clearStandbySlots();

    const front = this.getActiveFront();
    this.loadStream(
      front,
      resolved.clip.frontRelPath,
      resolved.localTimeSec,
      this.getChannelMaxHeight('front'),
    );
    this.frontBuffering = true;

    const rear = this.getActiveRear();
    if (this.canRearPlay(resolved.clip)) {
      this.loadStream(
        rear,
        resolved.clip.rearRelPath,
        resolved.localTimeSec,
        this.getChannelMaxHeight('rear'),
      );
      this.rearBuffering = true;
    } else {
      this.rearBuffering = false;
      rear.pause();
    }

    this.applyRateAndMute();

    if (this.playing) {
      this.safePlay(front);
      if (this.canRearPlay(resolved.clip)) {
        this.safePlay(rear);
      }
    }

    this.emit();
  }

  public setSpeed(rate: PlaybackSpeed): void {
    const prevPausedForSpeed = this.rearPausedForSpeed;
    this.speed = rate;
    this.rearPausedForSpeed = rate >= REAR_PAUSE_SPEED_THRESHOLD;
    this.applyRateAndMute();

    if (this.rearPausedForSpeed) {
      this.slots.rearA.pause();
      this.slots.rearB.pause();
    } else if (prevPausedForSpeed && this.rearEnabled) {
      const clip = this.getClip(this.activeClipIndex);
      if (clip && clip.rearRelPath) {
        const local = this.effectiveFrontLocalTime();
        this.rearStreamStartSec = local;
        const rear = this.getActiveRear();
        this.loadStream(rear, clip.rearRelPath, local, this.getChannelMaxHeight('rear'));
        this.applyRateAndMute();
        if (this.playing) {
          this.safePlay(rear);
        }
      }
    }

    this.emit();
  }

  public setStreamQuality(quality: StreamQuality): void {
    if (this.streamQuality === quality) return;
    this.streamQuality = quality;
    const clip = this.getClip(this.activeClipIndex);
    if (clip && this.mediaBaseUrl && this.mediaToken) {
      const heroChannel: 'front' | 'rear' = this.swapped ? 'rear' : 'front';
      const heroVideo = heroChannel === 'front' ? this.getActiveFront() : this.getActiveRear();
      const heroRelPath = heroChannel === 'front' ? clip.frontRelPath : clip.rearRelPath;
      if (heroRelPath && (heroChannel === 'front' || this.canRearPlay(clip))) {
        const local = this.effectiveFrontLocalTime();
        if (heroChannel === 'front') {
          this.frontStreamStartSec = local;
          this.frontBuffering = true;
        } else {
          this.rearStreamStartSec = local;
          this.rearBuffering = true;
        }
        this.loadStream(heroVideo, heroRelPath, local, this.getChannelMaxHeight(heroChannel));
        this.applyRateAndMute();
        if (this.playing) {
          this.safePlay(heroVideo);
        }
      }
      if (this.preloadedClipIndex !== null) {
        this.clearStandbySlots();
      }
    }
    this.emit();
  }

  public setSwapped(swapped: boolean): void {
    if (this.swapped === swapped) return;
    this.swapped = swapped;
    const clip = this.getClip(this.activeClipIndex);
    if (clip && this.mediaBaseUrl && this.mediaToken) {
      const local = this.effectiveFrontLocalTime();
      const front = this.getActiveFront();
      this.frontStreamStartSec = local;
      this.loadStream(front, clip.frontRelPath, local, this.getChannelMaxHeight('front'));
      this.frontBuffering = true;

      const rear = this.getActiveRear();
      if (this.canRearPlay(clip)) {
        this.rearStreamStartSec = local;
        this.loadStream(rear, clip.rearRelPath, local, this.getChannelMaxHeight('rear'));
        this.rearBuffering = true;
      }

      this.applyRateAndMute();
      if (this.playing) {
        this.safePlay(front);
        if (this.canRearPlay(clip)) {
          this.safePlay(rear);
        }
      }
      if (this.preloadedClipIndex !== null) {
        this.clearStandbySlots();
      }
    }
    this.emit();
  }

  public setRearEnabled(enabled: boolean): void {
    this.rearEnabled = enabled;
    if (!enabled) {
      this.clearVideoElement(this.slots.rearA);
      this.clearVideoElement(this.slots.rearB);
    } else if (!this.rearPausedForSpeed) {
      const clip = this.getClip(this.activeClipIndex);
      if (clip && clip.rearRelPath) {
        const local = this.effectiveFrontLocalTime();
        this.rearStreamStartSec = local;
        const rear = this.getActiveRear();
        this.loadStream(rear, clip.rearRelPath, local, this.getChannelMaxHeight('rear'));
        this.applyRateAndMute();
        if (this.playing) {
          this.safePlay(rear);
        }
      }
    }
    this.emit();
  }

  private preloadNextClipIfNeeded(remainingSec: number): void {
    if (!this.detail) return;
    const nextIndex = this.activeClipIndex + 1;
    if (nextIndex >= this.detail.clips.length) return;
    if (remainingSec > PRELOAD_LOOKAHEAD_SEC) return;
    if (this.preloadedClipIndex === nextIndex) return;

    const nextClip = this.detail.clips[nextIndex];
    const standbyFront = this.getStandbyFront();
    this.loadStream(standbyFront, nextClip.frontRelPath, 0, this.getChannelMaxHeight('front'));

    if (this.canRearPlay(nextClip)) {
      const standbyRear = this.getStandbyRear();
      this.loadStream(standbyRear, nextClip.rearRelPath, 0, this.getChannelMaxHeight('rear'));
    }

    this.applyRateAndMute();
    this.preloadedClipIndex = nextIndex;
  }

  private syncRearDrift(frontLocalSec: number, clip: ClipEntry): void {
    if (!this.canRearPlay(clip)) return;
    if (!this.playing || this.mediaDisconnected) return;

    const rear = this.getActiveRear();
    if (!rear.src) return;

    const rearLocalSec = this.effectiveRearLocalTime();
    const drift = Math.abs(frontLocalSec - rearLocalSec);
    if (drift <= REAR_DRIFT_THRESHOLD_SEC) return;

    // Prefer nudging currentTime only when seekable range covers the target offset
    const targetVideoTime = frontLocalSec - this.rearStreamStartSec;
    const seekable = rear.seekable;
    if (seekable && seekable.length > 0 && targetVideoTime >= 0) {
      let covered = false;
      for (let i = 0; i < seekable.length; i++) {
        if (targetVideoTime >= seekable.start(i) && targetVideoTime <= seekable.end(i)) {
          covered = true;
          break;
        }
      }
      if (covered) {
        rear.currentTime = targetVideoTime;
        return;
      }
    }

    // Otherwise reload live fMP4 pipe at the exact front local timestamp
    this.rearStreamStartSec = frontLocalSec;
    this.loadStream(rear, clip.rearRelPath, frontLocalSec, this.getChannelMaxHeight('rear'));
    this.applyRateAndMute();
    this.safePlay(rear);
  }

  public swapToNextClip(): void {
    if (this.swapping || !this.detail) return;
    const nextIndex = this.activeClipIndex + 1;
    if (nextIndex >= this.detail.clips.length) {
      this.playing = false;
      this.currentTimeSec = this.tripDurationSec;
      this.pauseAll();
      this.emit();
      return;
    }

    this.swapping = true;
    try {
      const nextClip = this.detail.clips[nextIndex];
      const oldFront = this.getActiveFront();
      const oldRear = this.getActiveRear();

      // Flip active slots atomically
      this.frontActiveSlot = this.frontActiveSlot === 'A' ? 'B' : 'A';
      this.rearActiveSlot = this.rearActiveSlot === 'A' ? 'B' : 'A';
      this.activeClipIndex = nextIndex;
      this.frontStreamStartSec = 0;
      this.rearStreamStartSec = 0;
      this.currentTimeSec = nextClip.tripOffsetSec;

      const newFront = this.getActiveFront();
      const frontMaxHeight = this.getChannelMaxHeight('front');
      const expectedFrontUrl = buildStreamUrl(
        this.mediaBaseUrl,
        this.mediaToken,
        nextClip.frontRelPath,
        0,
        frontMaxHeight,
      );
      if (newFront.src !== expectedFrontUrl) {
        this.loadStream(newFront, nextClip.frontRelPath, 0, frontMaxHeight);
      }

      const newRear = this.getActiveRear();
      if (this.canRearPlay(nextClip)) {
        const rearMaxHeight = this.getChannelMaxHeight('rear');
        const expectedRearUrl = buildStreamUrl(
          this.mediaBaseUrl,
          this.mediaToken,
          nextClip.rearRelPath,
          0,
          rearMaxHeight,
        );
        if (newRear.src !== expectedRearUrl) {
          this.loadStream(newRear, nextClip.rearRelPath, 0, rearMaxHeight);
        }
      } else {
        this.clearVideoElement(newRear);
        this.rearBuffering = false;
      }

      this.preloadedClipIndex = null;
      this.applyRateAndMute();

      oldFront.pause();
      oldRear.pause();

      if (this.playing) {
        this.safePlay(newFront);
        if (this.canRearPlay(nextClip)) {
          this.safePlay(newRear);
        }
      }

      this.emit();
    } finally {
      this.swapping = false;
    }
  }

  public tick(): void {
    const clip = this.getClip(this.activeClipIndex);
    if (!clip || this.mediaDisconnected) return;

    const frontLocal = this.effectiveFrontLocalTime();
    const clampedLocal = Math.min(frontLocal, clip.durationSec);
    const remainingSec = Math.max(0, clip.durationSec - clampedLocal);
    this.currentTimeSec = Math.min(this.tripDurationSec, clip.tripOffsetSec + clampedLocal);

    this.preloadNextClipIfNeeded(remainingSec);

    if (this.playing && remainingSec < SWAP_THRESHOLD_SEC && this.detail && this.activeClipIndex + 1 < this.detail.clips.length) {
      this.swapToNextClip();
      return;
    }

    this.syncRearDrift(clampedLocal, clip);
    this.emit();
  }

  public destroy(): void {
    this.pauseAll();
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups.length = 0;
    this.listeners.clear();
  }
}
