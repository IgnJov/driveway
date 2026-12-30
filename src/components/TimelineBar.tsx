import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ClipEntry,
  ExportClipChannel,
  GpsSample,
  GsensorSample,
  TripBookmark,
} from '../types/ipc';
import { PLAYBACK_SPEEDS, type PlaybackSpeed } from '../player/DualPlayerEngine';
import {
  MAX_EXPORT_DURATION_SEC,
  setExportRangeEnd,
  setExportRangeStart,
  shiftExportRange,
  type ExportRange,
} from '../player/exportRange';
import {
  buildIncidentMediaUrl,
  findActiveIncidentIndex,
  type TripIncident,
} from '../player/incidents';
import { buildTimelineSparkline } from '../player/sparkline';
import { formatDuration, formatWibTime } from '../player/tripClock';

const SCRUB_DEBOUNCE_MS = 140;
const SPARKLINE_W = 600;
const SPARKLINE_H = 32;

export interface TimelineBarProps {
  tripStartLocalIso: string | null;
  clips: ClipEntry[];
  incidents: TripIncident[];
  gpsSamples?: GpsSample[];
  gsensorSamples?: GsensorSample[];
  bumpThresholdG?: number;
  currentTimeSec: number;
  durationSec: number;
  playing: boolean;
  speed: PlaybackSpeed;
  activeClipIndex: number;
  mediaBaseUrl: string;
  mediaToken: string;
  onTogglePlay: () => void;
  onSeek: (timeSec: number) => void;
  onSpeedChange: (speed: PlaybackSpeed) => void;
  onJumpToIncident: (incident: TripIncident) => void;
  onStepIncident: (direction: 'prev' | 'next') => void;
  onOpenIncidentsTab: () => void;
  exportRange?: ExportRange | null;
  hasRearClips?: boolean;
  hasGps?: boolean;
  exportChannel?: ExportClipChannel;
  exporting?: boolean;
  exportStatus?: { kind: 'ok' | 'err'; text: string } | null;
  onToggleExportMode?: () => void;
  onExportRangeChange?: (next: ExportRange) => void;
  onExportChannelChange?: (channel: ExportClipChannel) => void;
  onMarkIn?: () => void;
  onMarkOut?: () => void;
  onRunExportMp4?: () => void;
  onRunExportGpx?: () => void;
  onCloseExport?: () => void;
  onDismissExportStatus?: () => void;
  bookmarks?: TripBookmark[];
  onAddBookmark?: (label: string) => void;
  onJumpToBookmark?: (bookmark: TripBookmark) => void;
  bookmarkComposerOpen?: boolean;
  onBookmarkComposerOpenChange?: (open: boolean) => void;
}

export const TimelineBar: React.FC<TimelineBarProps> = ({
  tripStartLocalIso,
  clips,
  incidents,
  gpsSamples = [],
  gsensorSamples = [],
  bumpThresholdG = 0.35,
  currentTimeSec,
  durationSec,
  playing,
  speed,
  activeClipIndex,
  mediaBaseUrl,
  mediaToken,
  onTogglePlay,
  onSeek,
  onSpeedChange,
  onJumpToIncident,
  onStepIncident,
  onOpenIncidentsTab,
  exportRange = null,
  hasRearClips = false,
  hasGps = false,
  exportChannel = 'front',
  exporting = false,
  exportStatus = null,
  onToggleExportMode,
  onExportRangeChange,
  onExportChannelChange,
  onMarkIn,
  onMarkOut,
  onRunExportMp4,
  onRunExportGpx,
  onCloseExport,
  onDismissExportStatus,
  bookmarks = [],
  onAddBookmark,
  onJumpToBookmark,
  bookmarkComposerOpen = false,
  onBookmarkComposerOpenChange,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const rangeDragRef = useRef<{
    kind: 'in' | 'out' | 'move';
    pointerId: number;
    startClientX: number;
    initialRange: ExportRange;
  } | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const bookmarkInputRef = useRef<HTMLInputElement | null>(null);
  const bookmarkWrapperRef = useRef<HTMLDivElement | null>(null);
  const [dragTimeSec, setDragTimeSec] = useState<number | null>(null);
  const [activeHandle, setActiveHandle] = useState<'in' | 'out' | 'move' | null>(null);
  const [hoveredIncident, setHoveredIncident] = useState<TripIncident | null>(null);
  const [hoveredBookmark, setHoveredBookmark] = useState<TripBookmark | null>(null);
  const [bookmarkLabel, setBookmarkLabel] = useState('');

  useEffect(() => {
    if (!bookmarkComposerOpen) return;
    setBookmarkLabel('');
    const timer = window.setTimeout(() => bookmarkInputRef.current?.focus(), 20);
    const onOutsideClick = (e: MouseEvent) => {
      if (
        bookmarkWrapperRef.current &&
        e.target instanceof Node &&
        !bookmarkWrapperRef.current.contains(e.target)
      ) {
        onBookmarkComposerOpenChange?.(false);
      }
    };
    window.addEventListener('mousedown', onOutsideClick);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('mousedown', onOutsideClick);
    };
  }, [bookmarkComposerOpen, onBookmarkComposerOpenChange]);

  const displayTimeSec = dragTimeSec !== null ? dragTimeSec : currentTimeSec;
  const safeDuration = Math.max(0.001, durationSec);
  const progressPct = Math.max(0, Math.min(100, (displayTimeSec / safeDuration) * 100));

  const activeIncidentIdx = useMemo(
    () => findActiveIncidentIndex(incidents, currentTimeSec, 3),
    [incidents, currentTimeSec],
  );

  const sparkline = useMemo(
    () => buildTimelineSparkline(gpsSamples, gsensorSamples, durationSec, bumpThresholdG),
    [gpsSamples, gsensorSamples, durationSec, bumpThresholdG],
  );

  const speedAreaPath = useMemo(() => {
    const pts = sparkline.speedPoints;
    if (pts.length < 2) return '';
    const lastIdx = pts.length - 1;
    let d = `M 0 ${SPARKLINE_H}`;
    for (let i = 0; i <= lastIdx; i++) {
      const x = (i / lastIdx) * SPARKLINE_W;
      const y = SPARKLINE_H - pts[i] * (SPARKLINE_H - 6);
      d += ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    d += ` L ${SPARKLINE_W} ${SPARKLINE_H} Z`;
    return d;
  }, [sparkline.speedPoints]);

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

  const hoveredPct = hoveredIncident
    ? Math.max(8, Math.min(92, (hoveredIncident.tSec / safeDuration) * 100))
    : 50;
  const hoveredBmPct = hoveredBookmark
    ? Math.max(8, Math.min(92, (hoveredBookmark.tSec / safeDuration) * 100))
    : 50;
  const hoveredThumbUrl = hoveredIncident
    ? buildIncidentMediaUrl(
        mediaBaseUrl,
        mediaToken,
        hoveredIncident.frontPhotoRelPath ?? hoveredIncident.rearPhotoRelPath,
      )
    : null;

  const rangeStartPct = exportRange
    ? Math.max(0, Math.min(100, (exportRange.startSec / safeDuration) * 100))
    : 0;
  const rangeEndPct = exportRange
    ? Math.max(rangeStartPct, Math.min(100, (exportRange.endSec / safeDuration) * 100))
    : 0;
  const exportSpanSec = exportRange ? Math.max(0, exportRange.endSec - exportRange.startSec) : 0;
  const exportSpanLabel =
    exportSpanSec >= 60 ? formatDuration(exportSpanSec) : `${Math.round(exportSpanSec)}s`;

  const startRangeDrag = (
    kind: 'in' | 'out' | 'move',
    e: React.PointerEvent<HTMLElement>,
  ) => {
    if (!exportRange || !onExportRangeChange || exporting) return;
    e.stopPropagation();
    e.preventDefault();
    rangeDragRef.current = {
      kind,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      initialRange: exportRange,
    };
    setActiveHandle(kind);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const moveRangeDrag = (e: React.PointerEvent<HTMLElement>) => {
    const drag = rangeDragRef.current;
    if (!drag || !exportRange || !onExportRangeChange || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    if (drag.kind === 'in' || drag.kind === 'out') {
      const t = timeFromClientX(e.clientX);
      if (t === null) return;
      const next =
        drag.kind === 'in'
          ? setExportRangeStart(drag.initialRange, t, durationSec)
          : setExportRangeEnd(drag.initialRange, t, durationSec);
      onExportRangeChange(next);
      scheduleDebouncedSeek(drag.kind === 'in' ? next.startSec : next.endSec);
    } else {
      const el = trackRef.current;
      if (!el || durationSec <= 0) return;
      const rect = el.getBoundingClientRect();
      const deltaSec = ((e.clientX - drag.startClientX) / Math.max(1, rect.width)) * durationSec;
      const next = shiftExportRange(drag.initialRange, deltaSec, durationSec);
      onExportRangeChange(next);
    }
  };

  const endRangeDrag = (e: React.PointerEvent<HTMLElement>) => {
    const drag = rangeDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    e.stopPropagation();
    rangeDragRef.current = null;
    setActiveHandle(null);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture was already released
    }
    if (drag.kind === 'in' || drag.kind === 'out') {
      flushSeek();
      setDragTimeSec(null);
    }
  };

  return (
    <div className="cockpit-surface relative z-30 flex h-[68px] shrink-0 items-center gap-3 px-3 text-zinc-100">
      {/* Inline Premiere-style export toolbar above timeline */}
      {(exportRange || exportStatus) && (
        <div className="absolute bottom-full left-1/2 z-40 mb-2 flex max-w-[calc(100%-16px)] -translate-x-1/2 flex-col items-center gap-1.5">
          {exportRange && (
            <div
              role="region"
              aria-label="Timeline export selection"
              className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-400/35 bg-[#0b0d11]/95 px-3 py-1.5 text-xs shadow-2xl backdrop-blur-xl"
            >
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={exporting}
                  onClick={onMarkIn}
                  title="Set In point to current playhead (I)"
                  className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-amber-400/50 hover:bg-amber-400/10 disabled:opacity-40"
                >
                  <span className="text-zinc-400">In</span>
                  <span className="font-mono font-semibold tabular-nums text-amber-300">
                    {formatDuration(exportRange.startSec)}
                  </span>
                </button>
                <span className="text-zinc-500" aria-hidden="true">
                  &rarr;
                </span>
                <button
                  type="button"
                  disabled={exporting}
                  onClick={onMarkOut}
                  title="Set Out point to current playhead (O)"
                  className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-amber-400/50 hover:bg-amber-400/10 disabled:opacity-40"
                >
                  <span className="text-zinc-400">Out</span>
                  <span className="font-mono font-semibold tabular-nums text-amber-300">
                    {formatDuration(exportRange.endSec)}
                  </span>
                </button>
                <span className="rounded bg-amber-400/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-amber-200">
                  {exportSpanLabel}
                  {exportSpanSec >= MAX_EXPORT_DURATION_SEC ? ' max' : ''}
                </span>
              </div>

              <span className="hidden h-4 w-px bg-white/10 sm:inline-block" aria-hidden="true" />

              <div
                className="flex items-center rounded-lg border border-white/[0.08] bg-black/40 p-0.5"
                role="group"
                aria-label="Export camera channel"
              >
                {(
                  [
                    { id: 'front', label: 'Front', requiresRear: false },
                    { id: 'pip', label: 'PiP', requiresRear: true },
                    { id: 'rear', label: 'Rear', requiresRear: true },
                  ] as const
                ).map((opt) => {
                  const disabled = exporting || (opt.requiresRear && !hasRearClips);
                  const active = exportChannel === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      disabled={disabled}
                      onClick={() => onExportChannelChange?.(opt.id)}
                      className={`rounded-md px-2 py-0.5 text-[11px] font-semibold transition ${
                        active
                          ? 'bg-amber-400 text-zinc-950'
                          : 'text-zinc-400 hover:text-zinc-100'
                      } disabled:cursor-not-allowed disabled:opacity-35`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <span className="hidden h-4 w-px bg-white/10 sm:inline-block" aria-hidden="true" />

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={exporting || !hasGps}
                  onClick={onRunExportGpx}
                  title={hasGps ? 'Export full trip GPS track as GPX' : 'No GPS data in this trip'}
                  className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
                >
                  GPX
                </button>
                <button
                  type="button"
                  disabled={exporting || exportSpanSec <= 0}
                  onClick={onRunExportMp4}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1 text-[11px] font-semibold text-zinc-950 shadow transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {exporting && (
                    <span className="h-3 w-3 animate-spin rounded-full border-2 border-zinc-900/30 border-t-zinc-950 motion-reduce:animate-none" />
                  )}
                  {exporting ? 'Exporting…' : 'Save MP4…'}
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  onClick={onCloseExport}
                  className="rounded-md p-1 text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100 disabled:opacity-40"
                  aria-label="Cancel export selection"
                  title="Close export bar (Esc)"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>
          )}

          {exportStatus && (
            <div
              role={exportStatus.kind === 'err' ? 'alert' : 'status'}
              aria-live={exportStatus.kind === 'err' ? 'assertive' : 'polite'}
              className={`flex max-w-xl items-center gap-2 rounded-lg border px-3 py-1 text-[11px] shadow-xl backdrop-blur-md ${
                exportStatus.kind === 'ok'
                  ? 'border-emerald-400/35 bg-emerald-950/90 text-emerald-200'
                  : 'border-rose-400/35 bg-rose-950/90 text-rose-200'
              }`}
            >
              <span className="truncate">{exportStatus.text}</span>
              {onDismissExportStatus && (
                <button
                  type="button"
                  onClick={onDismissExportStatus}
                  className="shrink-0 rounded p-0.5 hover:bg-white/10"
                  aria-label="Dismiss export status"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>
          )}
        </div>
      )}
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
      <div
        role="group"
        aria-label="Playback speed"
        className="hidden shrink-0 items-center gap-0.5 rounded-lg border border-white/[0.08] bg-black/40 p-0.5 sm:flex"
      >
        {PLAYBACK_SPEEDS.map((rate) => {
          const active = speed === rate;
          const isHigh = rate >= 4;
          return (
            <button
              key={rate}
              type="button"
              aria-pressed={active}
              onClick={() => onSpeedChange(rate)}
              className={`rounded-md px-1.5 py-1 font-mono text-[11px] font-semibold transition ${
                active
                  ? isHigh
                    ? 'bg-orange-500 text-zinc-950'
                    : 'bg-amber-400 text-zinc-950'
                  : 'text-zinc-400 hover:bg-white/10 hover:text-zinc-100'
              }`}
              title={isHigh ? `${rate}x speed (auto-pauses Rear PiP & mutes audio)` : `${rate}x speed`}
            >
              {rate}x
            </button>
          );
        })}
      </div>

      {/* Seamless multi-clip waveform scrubber */}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div
          ref={trackRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          className="group relative flex h-8 cursor-pointer items-center touch-none"
        >
          {/* Dedicated sibling slider element so markers & range handles are not nested inside role="slider" */}
          <div
            role="slider"
            tabIndex={0}
            aria-label="Trip timeline scrubber"
            aria-valuemin={0}
            aria-valuemax={Math.round(durationSec)}
            aria-valuenow={Math.round(displayTimeSec)}
            onKeyDown={(e) => {
              const step = e.shiftKey ? 15 : 5;
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                onSeek(Math.max(0, currentTimeSec - step));
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                onSeek(Math.min(durationSec, currentTimeSec + step));
              } else if (e.key === 'Home') {
                e.preventDefault();
                onSeek(0);
              } else if (e.key === 'End') {
                e.preventDefault();
                onSeek(durationSec);
              }
            }}
            className="absolute inset-0 z-0 rounded-lg"
          />
          {/* Floating hover preview card (outside overflow-hidden track) */}
          {hoveredIncident && (
            <div
              style={{ left: `${hoveredPct}%` }}
              className="pointer-events-none absolute bottom-full z-40 mb-2 w-40 -translate-x-1/2 overflow-hidden rounded-xl border border-white/15 bg-[#0b0d11]/95 p-1.5 shadow-2xl backdrop-blur-md"
            >
              {hoveredThumbUrl && (
                <img
                  src={hoveredThumbUrl}
                  alt={hoveredIncident.label}
                  className="mb-1.5 h-20 w-full rounded-lg bg-zinc-900 object-cover"
                />
              )}
              <div className="flex items-center gap-1.5">
                <span
                  className={`h-2 w-2 shrink-0 ${
                    hoveredIncident.kind === 'photo'
                      ? 'rounded-full bg-rose-400'
                      : 'rotate-45 bg-amber-400'
                  }`}
                />
                <span className="truncate text-[11px] font-semibold text-zinc-100">
                  {hoveredIncident.label}
                </span>
              </div>
              <div className="mt-0.5 flex items-center justify-between font-mono text-[10px] tabular-nums text-zinc-400">
                <span>
                  {tripStartLocalIso
                    ? formatWibTime(tripStartLocalIso, hoveredIncident.tSec)
                    : formatDuration(hoveredIncident.tSec)}
                </span>
                {hoveredIncident.peakG !== null && (
                  <span className="text-amber-300">{hoveredIncident.peakG.toFixed(2)}g</span>
                )}
              </div>
            </div>
          )}

          {/* Floating hover preview card for bookmarks */}
          {!hoveredIncident && hoveredBookmark && (
            <div
              style={{ left: `${hoveredBmPct}%` }}
              className="pointer-events-none absolute bottom-full z-40 mb-2 w-40 -translate-x-1/2 rounded-xl border border-sky-400/30 bg-[#0b0d11]/95 px-2.5 py-2 shadow-2xl backdrop-blur-md"
            >
              <div className="flex items-center gap-1.5">
                <span className="h-2 w-2 shrink-0 rounded-sm bg-sky-400" />
                <span className="truncate text-[11px] font-semibold text-zinc-100">
                  {hoveredBookmark.label}
                </span>
              </div>
              <div className="mt-0.5 font-mono text-[10px] tabular-nums text-sky-300">
                {tripStartLocalIso
                  ? formatWibTime(tripStartLocalIso, hoveredBookmark.tSec)
                  : formatDuration(hoveredBookmark.tSec)}
              </div>
            </div>
          )}

          {/* Waveform track surface (clipped) */}
          <div className="relative h-8 w-full overflow-hidden rounded-lg border border-white/[0.08] bg-black/50">
            {/* Speed + G-force sparkline */}
            {(speedAreaPath || sparkline.gBars.length > 0) && (
              <svg
                viewBox={`0 0 ${SPARKLINE_W} ${SPARKLINE_H}`}
                preserveAspectRatio="none"
                className="pointer-events-none absolute inset-0 h-full w-full"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="cockpitSpeedGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="rgba(255,255,255,0.16)" />
                    <stop offset="100%" stopColor="rgba(255,255,255,0.01)" />
                  </linearGradient>
                </defs>
                {speedAreaPath && <path d={speedAreaPath} fill="url(#cockpitSpeedGrad)" />}
                {sparkline.gBars.map((bar, i) => {
                  const bh = (bar.heightPct / 100) * (SPARKLINE_H - 4);
                  const x = (bar.xPct / 100) * SPARKLINE_W - 1.5;
                  return (
                    <rect
                      key={i}
                      x={x.toFixed(1)}
                      y={(SPARKLINE_H - bh).toFixed(1)}
                      width="3"
                      height={bh.toFixed(1)}
                      rx="1"
                      fill={bar.isBump ? 'rgba(245,158,11,0.65)' : 'rgba(245,158,11,0.32)'}
                    />
                  );
                })}
              </svg>
            )}

            {/* Subtle progress fill */}
            <div
              className="pointer-events-none absolute inset-y-0 left-0 bg-amber-400/15"
              style={{ width: `${progressPct}%` }}
            />

            {/* Dimmed curtains outside active export selection */}
            {exportRange && (
              <>
                <div
                  className="pointer-events-none absolute inset-y-0 left-0 z-10 bg-black/60"
                  style={{ width: `${rangeStartPct}%` }}
                />
                <div
                  className="pointer-events-none absolute inset-y-0 right-0 z-10 bg-black/60"
                  style={{ left: `${rangeEndPct}%` }}
                />
              </>
            )}

            {/* Clip boundary ticks */}
            {clips.slice(1).map((clip) => {
              const pct = Math.max(0, Math.min(100, (clip.tripOffsetSec / safeDuration) * 100));
              return (
                <div
                  key={clip.id}
                  className="pointer-events-none absolute top-0 h-full w-px bg-white/10"
                  style={{ left: `${pct}%` }}
                />
              );
            })}

            {/* Crisp vertical amber playhead */}
            <div
              className="pointer-events-none absolute bottom-0 top-0 z-20 w-0.5 -translate-x-1/2 bg-amber-300 shadow-[0_0_8px_rgba(251,191,36,0.9)]"
              style={{ left: `${progressPct}%` }}
            />
          </div>

          {/* Premiere-style draggable In / Out selection range & bracket handles */}
          {exportRange && (
            <>
              <div
                onPointerDown={(e) => startRangeDrag('move', e)}
                onPointerMove={moveRangeDrag}
                onPointerUp={endRangeDrag}
                onPointerCancel={endRangeDrag}
                style={{
                  left: `${rangeStartPct}%`,
                  width: `${Math.max(0.5, rangeEndPct - rangeStartPct)}%`,
                }}
                title="Drag to move selection"
                className="absolute inset-y-0 z-20 cursor-grab touch-none border-y-2 border-amber-400/90 bg-amber-400/15 active:cursor-grabbing"
              />

              {/* In bracket handle */}
              <div
                role="slider"
                tabIndex={0}
                aria-label="Export range start"
                aria-valuemin={0}
                aria-valuemax={Math.round(durationSec)}
                aria-valuenow={Math.round(exportRange.startSec)}
                onPointerDown={(e) => startRangeDrag('in', e)}
                onPointerMove={moveRangeDrag}
                onPointerUp={endRangeDrag}
                onPointerCancel={endRangeDrag}
                onKeyDown={(e) => {
                  if (!onExportRangeChange || exporting) return;
                  const step = e.shiftKey ? 5 : 1;
                  let next: ExportRange | null = null;
                  if (e.key === 'ArrowLeft') next = setExportRangeStart(exportRange, exportRange.startSec - step, durationSec);
                  else if (e.key === 'ArrowRight') next = setExportRangeStart(exportRange, exportRange.startSec + step, durationSec);
                  else if (e.key === 'Home') next = setExportRangeStart(exportRange, 0, durationSec);
                  else if (e.key === 'End') next = setExportRangeStart(exportRange, durationSec, durationSec);
                  if (next) {
                    e.preventDefault();
                    e.stopPropagation();
                    onExportRangeChange(next);
                    onSeek(next.startSec);
                  }
                }}
                style={{ left: `${rangeStartPct}%` }}
                title="Drag to set In point"
                className="absolute -bottom-0.5 -top-0.5 z-30 -ml-2 flex w-3.5 cursor-ew-resize touch-none items-center justify-center rounded-l-md bg-amber-400 shadow-md transition-colors hover:bg-amber-300"
              >
                <span className="h-4 w-0.5 rounded-full bg-zinc-950/70" aria-hidden="true" />
                {activeHandle === 'in' && (
                  <span className="pointer-events-none absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 rounded bg-zinc-950 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-amber-300 shadow ring-1 ring-amber-400/40">
                    {formatDuration(exportRange.startSec)}
                  </span>
                )}
              </div>

              {/* Out bracket handle */}
              <div
                role="slider"
                tabIndex={0}
                aria-label="Export range end"
                aria-valuemin={0}
                aria-valuemax={Math.round(durationSec)}
                aria-valuenow={Math.round(exportRange.endSec)}
                onPointerDown={(e) => startRangeDrag('out', e)}
                onPointerMove={moveRangeDrag}
                onPointerUp={endRangeDrag}
                onPointerCancel={endRangeDrag}
                onKeyDown={(e) => {
                  if (!onExportRangeChange || exporting) return;
                  const step = e.shiftKey ? 5 : 1;
                  let next: ExportRange | null = null;
                  if (e.key === 'ArrowLeft') next = setExportRangeEnd(exportRange, exportRange.endSec - step, durationSec);
                  else if (e.key === 'ArrowRight') next = setExportRangeEnd(exportRange, exportRange.endSec + step, durationSec);
                  else if (e.key === 'Home') next = setExportRangeEnd(exportRange, 0, durationSec);
                  else if (e.key === 'End') next = setExportRangeEnd(exportRange, durationSec, durationSec);
                  if (next) {
                    e.preventDefault();
                    e.stopPropagation();
                    onExportRangeChange(next);
                    onSeek(next.endSec);
                  }
                }}
                style={{ left: `${rangeEndPct}%` }}
                title="Drag to set Out point"
                className="absolute -bottom-0.5 -top-0.5 z-30 -ml-1.5 flex w-3.5 cursor-ew-resize touch-none items-center justify-center rounded-r-md bg-amber-400 shadow-md transition-colors hover:bg-amber-300"
              >
                <span className="h-4 w-0.5 rounded-full bg-zinc-950/70" aria-hidden="true" />
                {activeHandle === 'out' && (
                  <span className="pointer-events-none absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 rounded bg-zinc-950 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-amber-300 shadow ring-1 ring-amber-400/40">
                    {formatDuration(exportRange.endSec)}
                  </span>
                )}
              </div>
            </>
          )}

          {/* Clickable bookmark markers (sky-blue squares) */}
          {bookmarks.map((bm) => {
            const pct = Math.max(0, Math.min(100, (bm.tSec / safeDuration) * 100));
            return (
              <button
                key={bm.id}
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onJumpToBookmark?.(bm);
                }}
                onMouseEnter={() => setHoveredBookmark(bm)}
                onMouseLeave={() => setHoveredBookmark((cur) => (cur?.id === bm.id ? null : cur))}
                onFocus={() => setHoveredBookmark(bm)}
                onBlur={() => setHoveredBookmark((cur) => (cur?.id === bm.id ? null : cur))}
                style={{ left: `${pct}%` }}
                className="absolute top-1/2 z-20 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-[2px] border border-zinc-950 bg-sky-400 shadow transition hover:scale-125 hover:bg-sky-300"
                aria-label={`Jump to bookmark ${bm.label} at ${formatDuration(bm.tSec)}`}
              />
            );
          })}

          {/* Clickable incident markers: rose dots (photo) + amber diamonds (bump) */}
          {incidents.map((inc) => {
            const pct = Math.max(0, Math.min(100, (inc.tSec / safeDuration) * 100));
            const isPhoto = inc.kind === 'photo';
            return (
              <button
                key={inc.id}
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onJumpToIncident(inc);
                }}
                onMouseEnter={() => setHoveredIncident(inc)}
                onMouseLeave={() => setHoveredIncident((cur) => (cur?.id === inc.id ? null : cur))}
                onFocus={() => setHoveredIncident(inc)}
                onBlur={() => setHoveredIncident((cur) => (cur?.id === inc.id ? null : cur))}
                style={{ left: `${pct}%` }}
                className={
                  isPhoto
                    ? 'absolute top-1/2 z-20 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-zinc-950 bg-rose-400 shadow transition hover:scale-125 hover:bg-rose-300'
                    : 'absolute top-1/2 z-10 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-zinc-950 bg-amber-400/90 shadow transition hover:scale-125 hover:bg-amber-300'
                }
                aria-label={`Jump to ${inc.label} at ${formatDuration(inc.tSec)}`}
              />
            );
          })}
        </div>

        <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-zinc-400">
          <span>
            {formatDuration(displayTimeSec)} / {formatDuration(durationSec)}
          </span>
          <span className="text-zinc-200">{wibLabel}</span>
        </div>
      </div>

      {/* Incident stepper + clip counter */}
      <div className="hidden shrink-0 items-center gap-3 sm:flex">
        {incidents.length > 0 && (
          <div className="flex items-center rounded-lg border border-white/[0.08] bg-black/40 p-0.5 text-[11px] tabular-nums">
            <button
              type="button"
              onClick={() => onStepIncident('prev')}
              className="rounded-md px-1.5 py-0.5 text-zinc-300 transition hover:bg-white/10 hover:text-zinc-100"
              title="Previous incident ([)"
              aria-label="Previous incident"
            >
              <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <polygon points="16,4 6,12 16,20" />
              </svg>
            </button>
            <button
              type="button"
              onClick={onOpenIncidentsTab}
              className="px-1.5 py-0.5 font-mono font-semibold text-amber-300 transition hover:text-amber-200"
              title="Open Incidents tab"
            >
              {activeIncidentIdx >= 0 ? activeIncidentIdx + 1 : '–'}/{incidents.length}
            </button>
            <button
              type="button"
              onClick={() => onStepIncident('next')}
              className="rounded-md px-1.5 py-0.5 text-zinc-300 transition hover:bg-white/10 hover:text-zinc-100"
              title="Next incident (])"
              aria-label="Next incident"
            >
              <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <polygon points="8,4 18,12 8,20" />
              </svg>
            </button>
          </div>
        )}

        {clips.length > 0 && onAddBookmark && (
          <div ref={bookmarkWrapperRef} className="relative">
            <button
              type="button"
              onClick={() => onBookmarkComposerOpenChange?.(!bookmarkComposerOpen)}
              className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                bookmarkComposerOpen
                  ? 'border-sky-400/60 bg-sky-400/15 text-sky-200'
                  : 'border-white/10 bg-white/[0.04] text-zinc-200 hover:border-sky-400/50 hover:bg-sky-400/10 hover:text-sky-200'
              }`}
              title="Add bookmark at current time (B)"
            >
              Bookmark
            </button>
            {bookmarkComposerOpen && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const label =
                    bookmarkLabel.trim() || `Bookmark @ ${formatDuration(currentTimeSec)}`;
                  onAddBookmark(label);
                  setBookmarkLabel('');
                  onBookmarkComposerOpenChange?.(false);
                }}
                className="absolute bottom-full right-0 z-50 mb-2 flex w-60 flex-col gap-2 rounded-xl border border-white/15 bg-[#0b0d11]/95 p-2.5 shadow-2xl backdrop-blur-md"
              >
                <div className="flex items-center justify-between text-[10px] text-zinc-400">
                  <span className="font-semibold text-sky-300">New Bookmark</span>
                  <span className="font-mono tabular-nums">{formatDuration(currentTimeSec)}</span>
                </div>
                <input
                  ref={bookmarkInputRef}
                  type="text"
                  maxLength={80}
                  aria-label="Bookmark label"
                  value={bookmarkLabel}
                  onChange={(e) => setBookmarkLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      onBookmarkComposerOpenChange?.(false);
                    }
                  }}
                  placeholder="Bookmark label…"
                  className="rounded-lg border border-white/10 bg-black/50 px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-400"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => onBookmarkComposerOpenChange?.(false)}
                    className="rounded-md px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-100"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-md bg-sky-400 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-sky-300"
                  >
                    Save
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {clips.length > 0 && onToggleExportMode && (
          <button
            type="button"
            onClick={onToggleExportMode}
            className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
              exportRange
                ? 'border-amber-400/70 bg-amber-400/15 text-amber-200'
                : 'border-white/10 bg-white/[0.04] text-zinc-200 hover:border-amber-400/50 hover:bg-amber-400/10 hover:text-amber-200'
            }`}
            title="Select range on timeline to export (I / O)"
          >
            Export
          </button>
        )}

        <div className="flex flex-col items-end text-right">
          <span className="font-mono text-xs font-semibold tabular-nums text-zinc-200">
            {clips.length > 0 ? `Clip ${activeClipIndex + 1} / ${clips.length}` : 'No clips'}
          </span>
          <span className="text-[10px] text-zinc-400">
            {incidents.length > 0 ? `${incidents.length} flagged` : 'Continuous'}
          </span>
        </div>
      </div>
    </div>
  );
};
