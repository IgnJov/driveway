import React from 'react';
import type { AppSettings } from '../types/ipc';

export interface ConfigurePopoverProps {
  open: boolean;
  settings: AppSettings;
  onChange: (patch: Partial<AppSettings>) => void;
  onClose: () => void;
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
  return (
    <div className="space-y-1.5">
      <div className="text-[11px] font-medium text-zinc-400">{label}</div>
      <div className="flex rounded-md border border-zinc-800 bg-zinc-900 p-0.5">
        {options.map((opt) => {
          const active = value === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => onSelect(opt.value)}
              className={`flex-1 rounded px-2 py-1 text-[11px] font-semibold transition ${
                active
                  ? 'bg-amber-500 text-zinc-950 shadow-sm'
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
}) => {
  if (!open) return null;

  return (
    <>
      <div
        className="fixed inset-0 z-40"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        className="fixed right-3 top-14 z-50 max-h-[calc(100vh-4.5rem)] w-72 space-y-4 overflow-y-auto rounded-xl border border-zinc-700/80 bg-zinc-950/95 p-4 text-zinc-100 shadow-2xl backdrop-blur"
        role="dialog"
        aria-label="Viewer configuration"
      >
        <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
          <h3 className="text-sm font-semibold text-zinc-100">
            Settings
          </h3>
          <button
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
            <span className="font-mono font-semibold text-amber-300">
              {settings.splitPct}% / {100 - settings.splitPct}%
            </span>
          </div>
          <input
            type="range"
            min={40}
            max={82}
            step={1}
            value={settings.splitPct}
            onChange={(e) => onChange({ splitPct: Number(e.target.value) })}
            className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-zinc-800 accent-amber-500"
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

        {/* 3D Map Quality */}
        <SegmentedRow
          label="3D Map Quality"
          value={settings.mapQuality}
          options={[
            { value: 'full', label: 'Full' },
            { value: 'lite', label: 'Lite' },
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
        <label className="flex cursor-pointer items-center justify-between border-t border-zinc-800 pt-3">
          <div>
            <div className="text-xs font-medium text-zinc-200">Tilt-Shift Blur</div>
            <div className="text-[10px] text-zinc-500">
              Disable on low-end GPUs for extra FPS
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.tiltShiftEnabled}
            onClick={() => onChange({ tiltShiftEnabled: !settings.tiltShiftEnabled })}
            className={`relative h-5 w-9 rounded-full transition ${
              settings.tiltShiftEnabled ? 'bg-amber-500' : 'bg-zinc-700'
            }`}
          >
            <span
              className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition ${
                settings.tiltShiftEnabled ? 'left-4' : 'left-0.5'
              }`}
            />
          </button>
        </label>
      </div>
    </>
  );
};
