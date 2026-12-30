import React from 'react';
import type { TripSummary } from '../types/ipc';
import { formatDuration, formatTripClockLabel } from '../player/tripClock';

export interface TripsDrawerProps {
  open: boolean;
  trips: TripSummary[];
  activeTripId: string | null;
  onSelectTrip: (tripId: string) => void;
  onClose: () => void;
}

export const TripsDrawer: React.FC<TripsDrawerProps> = ({
  open,
  trips,
  activeTripId,
  onSelectTrip,
  onClose,
}) => {
  if (!open) return null;

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Slide-over drawer */}
      <aside
        className="fixed bottom-16 left-0 top-12 z-50 flex w-80 max-w-[85vw] flex-col border-r border-zinc-800 bg-zinc-950/95 text-zinc-100 shadow-2xl backdrop-blur"
        aria-label="Trips drawer"
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Recorded Trips</h2>
            <p className="text-[11px] text-zinc-400">
              {trips.length} trip{trips.length === 1 ? '' : 's'} detected
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
            aria-label="Close trips drawer"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          {trips.length === 0 ? (
            <div className="m-3 rounded-lg border border-dashed border-zinc-800 p-6 text-center text-xs text-zinc-500">
              No trips loaded yet. Insert a DDPAI SD card or open a DCIM folder.
            </div>
          ) : (
            <div className="divide-y divide-zinc-800/70">
              {trips.map((trip) => {
                const active = trip.id === activeTripId;
                return (
                  <button
                    key={trip.id}
                    type="button"
                    onClick={() => onSelectTrip(trip.id)}
                    className={`w-full border-l-2 px-4 py-3 text-left transition ${
                      active
                        ? 'border-amber-400 bg-amber-500/10'
                        : 'border-transparent hover:bg-zinc-900/80'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-zinc-100">
                        Trip {trip.index + 1}
                      </span>
                      <span
                        className={`text-[11px] font-medium tabular-nums ${
                          trip.hasGps ? 'text-zinc-200' : 'text-zinc-500'
                        }`}
                      >
                        {trip.hasGps ? `${trip.distanceKm.toFixed(1)} km` : 'No GPS'}
                      </span>
                    </div>

                    <div className="mt-0.5 font-mono text-[11px] tabular-nums text-zinc-400">
                      {formatTripClockLabel(trip.startLocalIso)}
                    </div>

                    <div className="mt-1.5 flex items-center gap-3 text-[11px] tabular-nums text-zinc-400">
                      <span>{formatDuration(trip.durationSec)}</span>
                      <span>
                        {trip.clipCount} clip{trip.clipCount === 1 ? '' : 's'}
                      </span>
                      {trip.hasGps && (
                        <span>max {Math.round(trip.maxSpeedKmh)} km/h</span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </aside>
    </>
  );
};
