import React from 'react';
import type { TripSummary } from '../types/ipc';
import { formatDuration, formatTripClockLabel } from '../player/tripClock';
import type { LayoutMode } from '../hooks/useKeyboardShortcuts';

export interface HeaderBarProps {
  activeTrip: TripSummary | null;
  tripCount: number;
  dcimRoot: string | null;
  layout: LayoutMode;
  tripsDrawerOpen: boolean;
  configureOpen: boolean;
  onToggleTripsDrawer: () => void;
  onOpenFolder: () => void;
  onLayoutChange: (layout: LayoutMode) => void;
  onToggleConfigure: () => void;
}

const LAYOUT_OPTIONS: Array<{ value: LayoutMode; label: string; title: string }> = [
  { value: 'footage', label: 'Footage', title: 'Footage-First split layout (M)' },
  { value: 'cinema', label: 'Cinema', title: 'Full footage with corner 3D mini-map (M)' },
  { value: 'map', label: 'Map', title: 'Map-First Overcooked 3D world (M)' },
];

export const HeaderBar: React.FC<HeaderBarProps> = ({
  activeTrip,
  tripCount,
  dcimRoot,
  layout,
  tripsDrawerOpen,
  configureOpen,
  onToggleTripsDrawer,
  onOpenFolder,
  onLayoutChange,
  onToggleConfigure,
}) => {
  return (
    <header className="relative z-30 flex h-12 shrink-0 items-center justify-between border-b border-zinc-800/90 bg-zinc-950/95 px-3 text-zinc-100 backdrop-blur">
      {/* Left: Trips toggle + Brand + Active trip label */}
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          type="button"
          onClick={onToggleTripsDrawer}
          className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition ${
            tripsDrawerOpen
              ? 'border-amber-500/70 bg-amber-500/15 text-amber-200'
              : 'border-zinc-700/80 bg-zinc-900 text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800'
          }`}
          title="Toggle Trips Drawer"
        >
          <span>Trips</span>
          <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-300">
            {tripCount}
          </span>
        </button>

        <div className="hidden h-5 w-px bg-zinc-800 sm:block" />

        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-gradient-to-br from-amber-400 to-orange-600 text-[11px] font-black text-zinc-950 shadow-sm">
            D
          </span>
          {activeTrip ? (
            <div className="flex min-w-0 items-center gap-2 truncate text-xs">
              <span className="font-semibold text-zinc-100">
                Trip {activeTrip.index + 1}
              </span>
              <span className="hidden text-zinc-400 sm:inline">
                {formatTripClockLabel(activeTrip.startLocalIso)}
              </span>
              <span className="hidden rounded bg-zinc-900 px-1.5 py-0.5 text-[11px] text-zinc-300 md:inline">
                {formatDuration(activeTrip.durationSec)}
              </span>
              {activeTrip.hasGps && (
                <span className="hidden rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-medium text-emerald-300 md:inline">
                  {activeTrip.distanceKm.toFixed(1)} km
                </span>
              )}
            </div>
          ) : (
            <span className="truncate text-xs font-medium text-zinc-400">
              DDPAI Drive World
            </span>
          )}
        </div>
      </div>

      {/* Right: Open Folder + Layout pills + Configure */}
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={onOpenFolder}
          className="rounded-md border border-zinc-700/80 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-200 transition hover:border-zinc-500 hover:bg-zinc-800"
          title={dcimRoot ? `Current folder: ${dcimRoot}` : 'Open DDPAI DCIM folder'}
        >
          Open Folder
        </button>

        <div
          className="flex items-center rounded-md border border-zinc-800 bg-zinc-900/90 p-0.5"
          role="group"
          aria-label="Layout preset"
        >
          {LAYOUT_OPTIONS.map((opt) => {
            const active = layout === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => onLayoutChange(opt.value)}
                title={opt.title}
                className={`rounded px-2.5 py-1 text-[11px] font-semibold transition ${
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

        <button
          type="button"
          onClick={onToggleConfigure}
          className={`flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition ${
            configureOpen
              ? 'border-amber-500/70 bg-amber-500/15 text-amber-200'
              : 'border-zinc-700/80 bg-zinc-900 text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800'
          }`}
          title="Configure layout, PiP, 3D camera, and style"
          aria-expanded={configureOpen}
        >
          <span aria-hidden="true">⚙</span>
          <span className="hidden sm:inline">Configure</span>
        </button>
      </div>
    </header>
  );
};
