import React from 'react';
import type { TripSummary } from '../types/ipc';
import { formatDuration, formatTripClockLabel } from '../player/tripClock';
import type { LayoutMode } from '../hooks/useKeyboardShortcuts';

export interface HeaderBarProps {
  activeTrip: TripSummary | null;
  activeTripName?: string | null;
  tripCount: number;
  dcimRoot: string | null;
  layout: LayoutMode;
  showDashboard: boolean;
  tripsDrawerOpen: boolean;
  configureOpen: boolean;
  onToggleTripsDrawer: () => void;
  onOpenFolder: () => void;
  onSelectDashboard: () => void;
  onLayoutChange: (layout: LayoutMode) => void;
  onToggleConfigure: () => void;
  updateVersion?: string | null;
  updateDownloadingPct?: number | null;
  onInstallUpdate?: () => void;
}

const LAYOUT_OPTIONS: Array<{ value: LayoutMode; label: string; title: string }> = [
  { value: 'footage', label: 'Footage', title: 'Footage-First split layout (M)' },
  { value: 'cinema', label: 'Cinema', title: 'Full footage with corner 3D mini-map (M)' },
  { value: 'map', label: 'Map', title: 'Map-First Overcooked 3D world (M)' },
];

export const HeaderBar: React.FC<HeaderBarProps> = ({
  activeTrip,
  activeTripName,
  tripCount,
  dcimRoot,
  layout,
  showDashboard,
  tripsDrawerOpen,
  configureOpen,
  onToggleTripsDrawer,
  onOpenFolder,
  onSelectDashboard,
  onLayoutChange,
  onToggleConfigure,
  updateVersion,
  updateDownloadingPct,
  onInstallUpdate,
}) => {
  return (
    <header className="cockpit-surface relative z-30 flex h-11 shrink-0 items-center justify-between px-3 text-zinc-100">
      {/* Left: Trips toggle + Active trip label */}
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          type="button"
          onClick={onToggleTripsDrawer}
          aria-expanded={tripsDrawerOpen}
          className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
            tripsDrawerOpen
              ? 'border-amber-400/50 bg-amber-400/15 text-amber-200'
              : 'border-white/[0.09] bg-white/[0.04] text-zinc-200 hover:border-white/20 hover:bg-white/[0.08]'
          }`}
          title="Toggle Trips Drawer"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="8" y1="6" x2="21" y2="6" />
            <line x1="8" y1="12" x2="21" y2="12" />
            <line x1="8" y1="18" x2="21" y2="18" />
            <line x1="3" y1="6" x2="3.01" y2="6" />
            <line x1="3" y1="12" x2="3.01" y2="12" />
            <line x1="3" y1="18" x2="3.01" y2="18" />
          </svg>
          <span>Trips</span>
          <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-zinc-200">
            {tripCount}
          </span>
        </button>

        <div className="hidden h-4 w-px bg-white/10 sm:block" />

        <div className="flex min-w-0 items-center gap-2">
          {activeTrip ? (
            <div className="flex min-w-0 items-center gap-2 truncate text-xs">
              <span className="truncate font-semibold text-zinc-100">
                {activeTripName && activeTripName !== `Trip ${activeTrip.index + 1}`
                  ? activeTripName
                  : `Trip ${activeTrip.index + 1}`}
              </span>
              {activeTripName && activeTripName !== `Trip ${activeTrip.index + 1}` && (
                <span className="hidden rounded bg-white/[0.06] px-1.5 py-0.5 font-medium tabular-nums text-[10px] text-zinc-400 sm:inline">
                  Trip {activeTrip.index + 1}
                </span>
              )}
              <span className="hidden tabular-nums text-zinc-400 sm:inline">
                {formatTripClockLabel(activeTrip.startLocalIso)}
              </span>
              <span className="hidden rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[11px] tabular-nums text-zinc-300 md:inline">
                {formatDuration(activeTrip.durationSec)}
              </span>
              {activeTrip.hasGps && (
                <span className="hidden rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-zinc-300 md:inline">
                  {activeTrip.distanceKm.toFixed(1)} km
                </span>
              )}
            </div>
          ) : (
            <span className="truncate text-xs font-medium text-zinc-400">
              DriveWay
            </span>
          )}
        </div>
      </div>

      {/* Right: Open Folder + Layout pills + Configure */}
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={onOpenFolder}
          aria-label="Open DCIM folder"
          className="flex items-center gap-1.5 rounded-lg border border-white/[0.09] bg-white/[0.04] px-2.5 py-1 text-xs font-medium text-zinc-200 transition hover:border-white/20 hover:bg-white/[0.08]"
          title={dcimRoot ? `Current folder: ${dcimRoot}` : 'Open DDPAI DCIM folder'}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
          </svg>
          <span className="hidden sm:inline">Open Folder</span>
        </button>

        <div
          className="flex items-center rounded-lg border border-white/[0.08] bg-black/40 p-0.5"
          role="group"
          aria-label="Workspace mode"
        >
          <button
            type="button"
            aria-pressed={showDashboard}
            onClick={onSelectDashboard}
            title="SD card Dashboard overview & incidents"
            className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
              showDashboard
                ? 'bg-amber-400 text-zinc-950 shadow-sm'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            Dashboard
          </button>
          {LAYOUT_OPTIONS.map((opt) => {
            const active = !showDashboard && layout === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => onLayoutChange(opt.value)}
                title={opt.title}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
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

        {updateVersion && onInstallUpdate && (
          <button
            type="button"
            onClick={onInstallUpdate}
            disabled={updateDownloadingPct !== null && updateDownloadingPct !== undefined}
            className="flex items-center gap-1.5 rounded-lg bg-amber-400 px-2.5 py-1 text-xs font-semibold text-zinc-950 shadow-sm transition hover:bg-amber-300 disabled:opacity-80"
            title={`Download and install DriveWay v${updateVersion}`}
          >
            <span className="tabular-nums">
              {updateDownloadingPct !== null && updateDownloadingPct !== undefined
                ? `Updating ${updateDownloadingPct}%…`
                : `Update v${updateVersion}`}
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggleConfigure}
          className={`flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
            configureOpen
              ? 'border-amber-400/50 bg-amber-400/15 text-amber-200'
              : 'border-white/[0.09] bg-white/[0.04] text-zinc-200 hover:border-white/20 hover:bg-white/[0.08]'
          }`}
          title="Configure layout, PiP, 3D camera, and style"
          aria-expanded={configureOpen}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="4" y1="21" x2="4" y2="14" />
            <line x1="4" y1="10" x2="4" y2="3" />
            <line x1="12" y1="21" x2="12" y2="12" />
            <line x1="12" y1="8" x2="12" y2="3" />
            <line x1="20" y1="21" x2="20" y2="16" />
            <line x1="20" y1="12" x2="20" y2="3" />
            <line x1="1" y1="14" x2="7" y2="14" />
            <line x1="9" y1="8" x2="15" y2="8" />
            <line x1="17" y1="16" x2="23" y2="16" />
          </svg>
          <span className="hidden sm:inline">Configure</span>
        </button>
      </div>
    </header>
  );
};
