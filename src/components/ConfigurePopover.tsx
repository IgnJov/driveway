import React, { useEffect, useId, useRef } from 'react';
import type { AppSettings } from '../types/ipc';
import type { AppUpdaterState } from '../hooks/useAppUpdater';

export interface ConfigurePopoverProps {
  open: boolean;
  settings: AppSettings;
  onChange: (patch: Partial<AppSettings>) => void;
  onClose: () => void;
  updater?: AppUpdaterState;
}

function SegmentedRow<T extends string>({
  label,
  value,
  options,
  onSelect,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onSelect: (next: T) => void;
}) {
  const labelId = useId();
  return (
    <div className="space-y-1.5">
      <div id={labelId} className="text-[11px] font-medium text-zinc-400">
        {label}
      </div>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        className="flex rounded-lg border border-white/[0.08] bg-black/40 p-0.5"
      >
        {options.map((opt) => {
          const active = value === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onSelect(opt.value)}
              className={`flex-1 rounded-md px-2 py-1 text-[11px] font-semibold transition ${
                active
                  ? 'bg-amber-400 text-zinc-950 shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export const ConfigurePopover: React.FC<ConfigurePopoverProps> = ({
  open,
  settings,
  onChange,
  onClose,
  updater,
}) => {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const tiltId = useId();
  const tiltDescId = useId();

  useEffect(() => {
    if (open) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      closeBtnRef.current?.focus();
    } else if (openerRef.current) {
      openerRef.current.focus();
      openerRef.current = null;
    }
  }, [open]);

  if (!open) return null;

  return (
    <>
      <div
        className="fixed inset-0 z-40"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        className="fixed right-2 top-[60px] z-50 max-h-[calc(100vh-148px)] w-80 space-y-4 overflow-y-auto rounded-[14px] border border-white/[0.09] bg-[#0b0d11]/95 p-4 text-zinc-100 shadow-2xl backdrop-blur-xl"
        role="dialog"
        aria-label="Viewer configuration"
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] pb-2">
          <h3 className="text-sm font-semibold text-zinc-100">
            Settings
          </h3>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
            aria-label="Close configure popover"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* Split ratio slider (40–82%) */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-zinc-400">Footage Split Ratio</span>
            <span className="font-mono font-semibold tabular-nums text-amber-300">
              {settings.splitPct}% / {100 - settings.splitPct}%
            </span>
          </div>
          <input
            type="range"
            min={40}
            max={82}
            step={1}
            aria-label="Footage Split Ratio"
            aria-valuetext={`${settings.splitPct}% footage, ${100 - settings.splitPct}% map`}
            value={settings.splitPct}
            onChange={(e) => onChange({ splitPct: Number(e.target.value) })}
            className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-amber-400"
          />
        </div>

        {/* Rear PiP */}
        <SegmentedRow
          label="Rear PiP"
          value={settings.pipPos}
          options={[
            { value: 'tr', label: 'Top-Right' },
            { value: 'tl', label: 'Top-Left' },
            { value: 'off', label: 'Off' },
          ]}
          onSelect={(pipPos) => onChange({ pipPos })}
        />

        {/* 3D Camera */}
        <SegmentedRow
          label="3D Camera"
          value={settings.cameraMode}
          options={[
            { value: 'isometric', label: 'Isometric' },
            { value: 'arcade', label: 'Arcade' },
            { value: 'overview', label: 'Overview' },
          ]}
          onSelect={(cameraMode) => onChange({ cameraMode })}
        />

        {/* Lighting Mood */}
        <SegmentedRow
          label="Lighting"
          value={settings.lightingMood}
          options={[
            { value: 'auto', label: 'Auto' },
            { value: 'day', label: 'Day' },
            { value: 'sunset', label: 'Sunset' },
            { value: 'night', label: 'Night' },
          ]}
          onSelect={(lightingMood) => onChange({ lightingMood })}
        />

        {/* 3D Car Style */}
        <SegmentedRow
          label="3D Car Style"
          value={settings.carStyle}
          options={[
            { value: 'van', label: 'Van' },
            { value: 'suv', label: 'SUV' },
            { value: 'hatch', label: 'Hatch' },
          ]}
          onSelect={(carStyle) => onChange({ carStyle })}
        />

        {/* Map View */}
        <SegmentedRow
          label="Map View"
          value={settings.mapQuality}
          options={[
            { value: 'full', label: 'Full 3D' },
            { value: 'lite', label: 'Lite 3D' },
            { value: '2d', label: '2D Nav' },
          ]}
          onSelect={(mapQuality) => onChange({ mapQuality })}
        />

        {/* Video Stream */}
        <SegmentedRow
          label="Video Stream"
          value={settings.streamQuality}
          options={[
            { value: '1080p', label: '1080p Fast' },
            { value: 'source', label: 'Source 1600p' },
          ]}
          onSelect={(streamQuality) => onChange({ streamQuality })}
        />

        {/* Tilt-Shift toggle */}
        <div
          onClick={() => onChange({ tiltShiftEnabled: !settings.tiltShiftEnabled })}
          className="flex cursor-pointer items-center justify-between border-t border-zinc-800 pt-3"
        >
          <div>
            <div id={tiltId} className="text-xs font-medium text-zinc-200">
              Tilt-Shift Blur
            </div>
            <div id={tiltDescId} className="text-[10px] text-zinc-400">
              Disable on low-end GPUs for extra FPS
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.tiltShiftEnabled}
            aria-labelledby={tiltId}
            aria-describedby={tiltDescId}
            onClick={(e) => {
              e.stopPropagation();
              onChange({ tiltShiftEnabled: !settings.tiltShiftEnabled });
            }}
            className={`relative h-5 w-9 rounded-full transition-colors motion-reduce:transition-none ${
              settings.tiltShiftEnabled ? 'bg-amber-400' : 'bg-zinc-700'
            }`}
          >
            <span
              className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform motion-reduce:transition-none ${
                settings.tiltShiftEnabled ? 'translate-x-4' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {/* Updates section */}
        {updater && (
          <div className="flex items-center justify-between gap-2 border-t border-zinc-800 pt-3">
            <div className="min-w-0">
              <div className="text-xs font-medium text-zinc-200">
                DriveWay v{updater.currentVersion}
              </div>
              <div className="truncate text-[10px] text-zinc-400">
                {updater.status === 'checking'
                  ? 'Checking for updates…'
                  : updater.status === 'up-to-date'
                    ? 'Up to date'
                    : updater.status === 'available'
                      ? `v${updater.availableVersion} available`
                      : updater.status === 'downloading'
                        ? `Downloading ${updater.progressPct ?? 0}%…`
                        : updater.status === 'ready'
                          ? 'Installing & restarting…'
                          : updater.status === 'error'
                            ? updater.error ?? 'Update check failed'
                            : 'Signed GitHub Releases'}
              </div>
            </div>
            {updater.status === 'available' && updater.availableVersion ? (
              <button
                type="button"
                onClick={() => void updater.installUpdate()}
                className="shrink-0 rounded-lg bg-amber-400 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-amber-300"
              >
                Update to v{updater.availableVersion}
              </button>
            ) : updater.status === 'downloading' || updater.status === 'ready' ? (
              <span className="shrink-0 rounded-lg bg-amber-400/20 px-2.5 py-1 text-[11px] font-semibold tabular-nums text-amber-200">
                {updater.status === 'ready' ? 'Restarting…' : `${updater.progressPct ?? 0}%`}
              </span>
            ) : (
              <button
                type="button"
                disabled={updater.status === 'checking'}
                onClick={() => void updater.checkForUpdates(true)}
                className="shrink-0 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition hover:bg-white/[0.08] disabled:opacity-50"
              >
                {updater.status === 'checking' ? 'Checking…' : 'Check for updates'}
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
};
