import React, { useEffect, useRef } from 'react';
import type { DualPlayerSlots, PlayerState } from '../player/DualPlayerEngine';

export type PipPosition = 'tr' | 'tl' | 'off';

export interface TelemetryHud {
  speedKmh: number;
  headingDeg?: number;
  hasGps: boolean;
}

export interface VideoStageProps {
  playerState: PlayerState;
  pipPos: PipPosition;
  telemetry?: TelemetryHud;
  onVideoSlotsReady: (slots: DualPlayerSlots) => void;
  onSwapChannels: () => void;
  onOpenFolder?: () => void;
  onTogglePlay?: () => void;
  cornerMapSlot?: React.ReactNode;
  className?: string;
}

/**
 * DOM-stable dual-channel double-buffered video stage.
 *
 * All four <video> elements stay mounted in the exact same DOM positions
 * across footage/cinema/map layout changes and Front/Rear swaps so WebView2
 * never unmounts or reloads active streams.
 */
export const VideoStage: React.FC<VideoStageProps> = ({
  playerState,
  pipPos,
  telemetry,
  onVideoSlotsReady,
  onSwapChannels,
  onOpenFolder,
  onTogglePlay,
  cornerMapSlot,
  className = '',
}) => {
  const frontARef = useRef<HTMLVideoElement | null>(null);
  const frontBRef = useRef<HTMLVideoElement | null>(null);
  const rearARef = useRef<HTMLVideoElement | null>(null);
  const rearBRef = useRef<HTMLVideoElement | null>(null);
  const registeredRef = useRef(false);

  useEffect(() => {
    if (registeredRef.current) return;
    if (frontARef.current && frontBRef.current && rearARef.current && rearBRef.current) {
      registeredRef.current = true;
      onVideoSlotsReady({
        frontA: frontARef.current,
        frontB: frontBRef.current,
        rearA: rearARef.current,
        rearB: rearBRef.current,
      });
    }
  }, [onVideoSlotsReady]);

  const frontIsHero = !playerState.swapped;
  const pipVisible = pipPos !== 'off' && playerState.rearEnabled;
  const pipPositionClass = pipPos === 'tl' ? 'left-3 top-3' : 'right-3 top-3';

  const heroClass =
    'absolute inset-0 z-0 h-full w-full bg-black';
  const pipClass = `absolute ${pipPositionClass} z-20 aspect-video w-[26%] min-w-[160px] max-w-[340px] overflow-hidden rounded-xl border border-white/15 bg-zinc-950 shadow-2xl`;
  const hiddenPipClass =
    'pointer-events-none absolute right-3 top-3 z-0 h-1 w-1 opacity-0 overflow-hidden';

  const frontContainerClass = frontIsHero
    ? heroClass
    : pipVisible
      ? pipClass
      : hiddenPipClass;
  const rearContainerClass = !frontIsHero
    ? heroClass
    : pipVisible
      ? pipClass
      : hiddenPipClass;

  const frontAVisible = playerState.activeFrontSlot === 'A';
  const rearAVisible = playerState.activeRearSlot === 'A';

  return (
    <div
      className={`relative h-full w-full overflow-hidden bg-black select-none ${className}`}
    >
      {/* Front channel double-buffer (DOM-stable) */}
      <div
        role="button"
        tabIndex={0}
        aria-label={frontIsHero ? 'Play or pause front video' : 'Swap front video to main view'}
        className={frontContainerClass}
        onClick={frontIsHero ? onTogglePlay : onSwapChannels}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (frontIsHero) onTogglePlay?.();
            else onSwapChannels();
          }
        }}
        title={frontIsHero ? 'Click to Play/Pause (Space)' : 'Click to swap Front/Rear (S)'}
      >
        <video
          ref={frontARef}
          playsInline
          preload="auto"
          className={`absolute inset-0 h-full w-full object-contain transition-opacity duration-75 ${
            frontAVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        />
        <video
          ref={frontBRef}
          playsInline
          preload="auto"
          className={`absolute inset-0 h-full w-full object-contain transition-opacity duration-75 ${
            !frontAVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        />
        {!frontIsHero && pipVisible && (
          <span className="absolute left-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-100">
            Front
          </span>
        )}
      </div>

      {/* Rear channel double-buffer (DOM-stable) */}
      <div
        role="button"
        tabIndex={!frontIsHero || pipVisible ? 0 : -1}
        aria-label={!frontIsHero ? 'Play or pause rear video' : 'Swap rear video to main view'}
        className={rearContainerClass}
        onClick={!frontIsHero ? onTogglePlay : onSwapChannels}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (!frontIsHero) onTogglePlay?.();
            else onSwapChannels();
          }
        }}
        title={!frontIsHero ? 'Click to Play/Pause (Space)' : 'Click to swap Front/Rear (S)'}
      >
        <video
          ref={rearARef}
          playsInline
          muted
          preload="auto"
          className={`absolute inset-0 h-full w-full object-contain transition-opacity duration-75 ${
            rearAVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        />
        <video
          ref={rearBRef}
          playsInline
          muted
          preload="auto"
          className={`absolute inset-0 h-full w-full object-contain transition-opacity duration-75 ${
            !rearAVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        />
        {frontIsHero && pipVisible && (
          <span className="absolute left-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-100">
            Rear
          </span>
        )}
        {playerState.rearPausedForSpeed && pipVisible && frontIsHero && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/55 backdrop-blur-[1px]">
            <span className="rounded-full border border-amber-400/50 bg-zinc-950/85 px-2.5 py-1 text-[10px] font-semibold text-amber-300">
              Rear paused at 4x+
            </span>
          </div>
        )}
        {!playerState.hasRearClip && pipVisible && frontIsHero && !playerState.mediaDisconnected && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-zinc-950/90 text-zinc-400">
            <span className="text-[10px] font-semibold uppercase tracking-wide">
              No Rear Clip
            </span>
          </div>
        )}
        {playerState.hasRearClip &&
          playerState.rearBuffering &&
          !playerState.rearPausedForSpeed &&
          pipVisible &&
          frontIsHero &&
          !playerState.mediaDisconnected && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-zinc-950/65 backdrop-blur-[1px]">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-500 border-t-amber-400 motion-reduce:animate-none" />
              <span className="text-[10px] font-medium text-zinc-200">
                Buffering Rear...
              </span>
            </div>
          )}
      </div>

      {/* Main footage subtle buffering overlay (keeps last frame visible underneath) */}
      {(playerState.swapped
        ? playerState.hasRearClip && playerState.rearBuffering
        : playerState.frontBuffering) &&
        playerState.clipCount > 0 &&
        !playerState.mediaDisconnected && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-zinc-950/30">
            <div className="flex items-center gap-2.5 rounded-full border border-white/15 bg-zinc-950/80 px-3.5 py-1.5 shadow-xl backdrop-blur-sm">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-500 border-t-amber-400 motion-reduce:animate-none" />
              <span className="text-xs font-medium text-zinc-100">
                Buffering {playerState.swapped ? 'Rear' : 'Front'} stream · Clip{' '}
                {playerState.activeClipIndex + 1} / {playerState.clipCount}
              </span>
            </div>
          </div>
        )}

      {/* Top-left active clip badge & speed/rear badges */}
      <div className="pointer-events-none absolute left-3 top-3 z-30 flex flex-wrap items-center gap-1.5">
        {playerState.clipCount > 0 && (
          <span className="flex items-center gap-1.5 rounded-full border border-white/10 bg-[#090b0f]/70 px-2.5 py-1 text-[11px] font-semibold tabular-nums text-zinc-100 backdrop-blur-md">
            <span className="h-1.5 w-1.5 rounded-full bg-rose-400" aria-hidden="true" />
            {playerState.swapped ? 'REAR' : 'FRONT'} · Clip {playerState.activeClipIndex + 1} /{' '}
            {playerState.clipCount}
          </span>
        )}
        {playerState.rearPausedForSpeed && (
          <span className="rounded-full border border-amber-400/40 bg-amber-950/80 px-2.5 py-1 text-[11px] font-semibold text-amber-200 backdrop-blur-md">
            Rear paused at 4x+ · Muted
          </span>
        )}
      </div>

      {/* Swap Front / Rear quick button (bottom-right) */}
      {pipVisible && (
        <button
          type="button"
          onClick={onSwapChannels}
          aria-label="Swap Front and Rear camera views"
          className="absolute bottom-3 right-3 z-30 rounded-full border border-white/15 bg-[#090b0f]/75 px-2.5 py-1 text-[11px] font-semibold text-zinc-100 shadow backdrop-blur-md transition hover:border-amber-400/70 hover:bg-zinc-900"
          title="Swap Front / Rear view (S)"
        >
          Swap F/R
        </button>
      )}

      {/* Live telemetry HUD pill (bottom-left) */}
      {telemetry && (
        <div className="pointer-events-none absolute bottom-3 left-3 z-30 flex items-center gap-2 rounded-full border border-white/10 bg-[#090b0f]/75 px-3 py-1 text-xs font-medium text-zinc-100 shadow-lg backdrop-blur-md">
          {telemetry.hasGps ? (
            <>
              <span className="font-mono text-sm font-bold tabular-nums text-amber-300">
                {Math.round(telemetry.speedKmh)}
              </span>
              <span className="text-[10px] uppercase tracking-wider text-zinc-400">
                km/h
              </span>
              {typeof telemetry.headingDeg === 'number' && (
                <span className="border-l border-zinc-700 pl-2 font-mono text-[11px] tabular-nums text-zinc-300">
                  {Math.round(telemetry.headingDeg)}°
                </span>
              )}
            </>
          ) : (
            <span className="text-[11px] font-semibold text-amber-300">
              GPS Signal Lost
            </span>
          )}
        </div>
      )}

      {/* Optional Cinema mode corner 3D mini-map slot */}
      {cornerMapSlot && (
        <div className="absolute bottom-14 right-3 z-30 h-48 max-h-[38%] w-64 overflow-hidden rounded-xl border border-zinc-600/80 bg-zinc-950/85 shadow-2xl ring-1 ring-black/60 backdrop-blur">
          {cornerMapSlot}
        </div>
      )}

      {/* Empty state when no clips loaded */}
      {playerState.clipCount === 0 && !playerState.mediaDisconnected && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-black/80 p-4 text-center">
          <p className="text-sm font-medium text-zinc-200">No video clips loaded</p>
          <p className="text-xs text-zinc-400">Select a trip or open a DDPAI DCIM folder to begin playback.</p>
          {onOpenFolder && (
            <button
              type="button"
              onClick={onOpenFolder}
              className="mt-1 rounded-lg bg-amber-400 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300"
            >
              Open Folder
            </button>
          )}
        </div>
      )}

      {/* SD card disconnected banner */}
      {playerState.mediaDisconnected && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="sd-disconnected-title"
          className="absolute inset-0 z-40 flex items-center justify-center bg-zinc-950/85 p-4 backdrop-blur-sm"
        >
          <div className="cockpit-surface max-w-sm rounded-xl border-red-500/50 p-5 text-center shadow-2xl">
            <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-red-500/15 text-red-400">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
            </div>
            <h3 id="sd-disconnected-title" className="text-sm font-semibold text-zinc-100">
              SD card disconnected
            </h3>
            <p className="mt-1 text-xs text-zinc-400">
              {playerState.errorMessage ?? 'Reconnect the DDPAI SD card or choose a DCIM folder.'}
            </p>
            <div className="mt-2.5 flex items-center justify-center gap-2 text-[11px] text-amber-300/90">
              <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400 motion-reduce:animate-none" />
              <span>Waiting for SD card reconnect…</span>
            </div>
            {onOpenFolder && (
              <button
                type="button"
                autoFocus
                onClick={onOpenFolder}
                className="mt-4 rounded-lg bg-amber-400 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300"
              >
                Open Folder
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
