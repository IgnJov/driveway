import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ClipEntry, EventPin } from '../types/ipc';
import { PLAYBACK_SPEEDS, type PlaybackSpeed } from '../player/DualPlayerEngine';
import { formatDuration, formatWibTime } from '../player/tripClock';

const SCRUB_DEBOUNCE_MS = 140;

export interface TimelineBarProps {
  tripStartLocalIso: string | null;
  clips: ClipEntry[];
  eventPins: EventPin[];
  currentTimeSec: number;
  durationSec: number;
  playing: boolean;
  speed: PlaybackSpeed;
  activeClipIndex: number;
  onTogglePlay: () => void;
  onSeek: (timeSec: number) => void;
  onSpeedChange: (speed: PlaybackSpeed) => void;
}

export const TimelineBar: React.FC<TimelineBarProps> = ({
  tripStartLocalIso,
  clips,
  eventPins,
  currentTimeSec,
  durationSec,
  playing,
  speed,
  activeClipIndex,
  onTogglePlay,
  onSeek,
  onSpeedChange,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const [dragTimeSec, setDragTimeSec] = useState<number | null>(null);

  const displayTimeSec = dragTimeSec !== null ? dragTimeSec : currentTimeSec;
  const safeDuration = Math.max(0.001, durationSec);
  const progressPct = Math.max(0, Math.min(100, (displayTimeSec / safeDuration) * 100));

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, []);

  const timeFromClientX = useCallback(
    (clientX: number): number | null => {
      const el = trackRef.current;
      if (!el || durationSec <= 0) return null;
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      return ratio * durationSec;
    },
    [durationSec],
  );

  const scheduleDebouncedSeek = useCallback(
    (timeSec: number) => {
      setDragTimeSec(timeSec);
      pendingSeekRef.current = timeSec;
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        if (pendingSeekRef.current !== null) {
          const target = pendingSeekRef.current;
          pendingSeekRef.current = null;
          onSeek(target);
        }
      }, SCRUB_DEBOUNCE_MS);
    },
    [onSeek],
  );

  const flushSeek = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (pendingSeekRef.current !== null) {
      const target = pendingSeekRef.current;
      pendingSeekRef.current = null;
      onSeek(target);
    }
  }, [onSeek]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    const t = timeFromClientX(e.clientX);
    if (t !== null) {
      scheduleDebouncedSeek(t);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const t = timeFromClientX(e.clientX);
    if (t !== null) {
      scheduleDebouncedSeek(t);
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture was already released
    }
    flushSeek();
    setDragTimeSec(null);
  };

  const wibLabel = tripStartLocalIso
    ? formatWibTime(tripStartLocalIso, displayTimeSec)
    : formatDuration(displayTimeSec);

  return (
    <div className="z-30 flex h-16 shrink-0 items-center gap-3 border-t border-zinc-800/90 bg-zinc-950 px-3 text-zinc-100">
      {/* Play / Pause */}
      <button
        type="button"
        onClick={onTogglePlay}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-400 text-zinc-950 shadow transition hover:bg-amber-300 active:scale-95"
        title={playing ? 'Pause (Space)' : 'Play (Space)'}
        aria-label={playing ? 'Pause' : 'Play'}
      >
        {playing ? (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <rect x="6" y="4" width="4" height="16" rx="1" />
            <rect x="14" y="4" width="4" height="16" rx="1" />
          </svg>
        ) : (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" className="translate-x-px" aria-hidden="true">
            <polygon points="6,4 20,12 6,20" />
          </svg>
        )}
      </button>

      {/* Speed buttons */}
      <div className="hidden shrink-0 items-center rounded-md border border-zinc-800 bg-zinc-900 p-0.5 sm:flex">
        {PLAYBACK_SPEEDS.map((rate) => {
          const active = speed === rate;
          const isHigh = rate >= 4;
          return (
            <button
              key={rate}
              type="button"
              onClick={() => onSpeedChange(rate)}
              className={`rounded px-1.5 py-1 font-mono text-[11px] font-semibold transition ${
                active
                  ? isHigh
                    ? 'bg-orange-500 text-zinc-950'
                    : 'bg-zinc-200 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
              title={isHigh ? `${rate}x speed (auto-pauses Rear PiP & mutes audio)` : `${rate}x speed`}
            >
              {rate}x
            </button>
          );
        })}
      </div>

      {/* Seamless multi-clip scrubber */}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div
          ref={trackRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          className="group relative flex h-6 cursor-pointer items-center touch-none"
          role="slider"
          aria-label="Trip timeline scrubber"
          aria-valuemin={0}
          aria-valuemax={Math.round(durationSec)}
          aria-valuenow={Math.round(displayTimeSec)}
          tabIndex={0}
        >
          {/* Base track */}
          <div className="relative h-2 w-full overflow-hidden rounded-full bg-zinc-800 transition-all group-hover:h-2.5">
            {/* Fill */}
            <div
              className="h-full bg-amber-400"
              style={{ width: `${progressPct}%` }}
            />

            {/* Clip boundary ticks */}
            {clips.slice(1).map((clip) => {
              const pct = Math.max(0, Math.min(100, (clip.tripOffsetSec / safeDuration) * 100));
              return (
                <div
                  key={clip.id}
                  className="pointer-events-none absolute top-0 h-full w-px bg-zinc-950/75"
                  style={{ left: `${pct}%` }}
                />
              );
            })}
          </div>

          {/* Clickable EventPin dots */}
          {eventPins.map((pin) => {
            const pct = Math.max(0, Math.min(100, (pin.tSec / safeDuration) * 100));
            return (
              <button
                key={pin.id}
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onSeek(pin.tSec);
                }}
                style={{ left: `${pct}%` }}
                className="absolute top-1/2 z-10 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-zinc-950 bg-rose-400 shadow transition hover:scale-125 hover:bg-rose-300"
                title={`${pin.label} (${formatDuration(pin.tSec)})`}
                aria-label={`Jump to event ${pin.label}`}
              />
            );
          })}

          {/* Scrubber thumb */}
          <div
            className="pointer-events-none absolute top-1/2 z-20 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-zinc-950 bg-amber-300 shadow"
            style={{ left: `${progressPct}%` }}
          />
        </div>

        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-zinc-400">
          <span>
            {formatDuration(displayTimeSec)} / {formatDuration(durationSec)}
          </span>
          <span className="text-zinc-300">{wibLabel}</span>
        </div>
      </div>

      {/* Right clip counter */}
      <div className="hidden shrink-0 flex-col items-end text-right sm:flex">
        <span className="font-mono text-xs font-semibold tabular-nums text-zinc-200">
          {clips.length > 0 ? `Clip ${activeClipIndex + 1} / ${clips.length}` : 'No clips'}
        </span>
        <span className="text-[10px] text-zinc-500">
          {eventPins.length > 0 ? `${eventPins.length} pins` : 'Continuous'}
        </span>
      </div>
    </div>
  );
};
