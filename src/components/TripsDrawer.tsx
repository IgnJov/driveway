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
            ✕
          </button>
        </div>

        <div className="flex-1 space-y-2 overflow-y-auto p-3">
          {trips.length === 0 ? (
            <div className="rounded-lg border border-dashed border-zinc-800 p-6 text-center text-xs text-zinc-500">
              No trips loaded yet. Insert a DDPAI SD card or open a DCIM folder.
            </div>
          ) : (
            trips.map((trip) => {
              const active = trip.id === activeTripId;
              return (
                <button
                  key={trip.id}
                  type="button"
                  onClick={() => onSelectTrip(trip.id)}
                  className={`w-full rounded-lg border p-3 text-left transition ${
                    active
                      ? 'border-amber-500/80 bg-amber-500/10 ring-1 ring-amber-500/40'
                      : 'border-zinc-800 bg-zinc-900/70 hover:border-zinc-600 hover:bg-zinc-900'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-zinc-100">
                      Trip {trip.index + 1}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        trip.hasGps
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-zinc-800 text-zinc-400'
                      }`}
                    >
                      {trip.hasGps ? `${trip.distanceKm.toFixed(1)} km` : 'No GPS'}
                    </span>
                  </div>

                  <div className="mt-1 font-mono text-[11px] text-zinc-400">
                    {formatTripClockLabel(trip.startLocalIso)}
                  </div>

                  <div className="mt-2 flex items-center gap-3 text-[11px] text-zinc-300">
                    <span>{formatDuration(trip.durationSec)}</span>
                    <span className="text-zinc-600">•</span>
                    <span>
                      {trip.clipCount} clip{trip.clipCount === 1 ? '' : 's'}
                    </span>
                    {trip.hasGps && (
                      <>
                        <span className="text-zinc-600">•</span>
                        <span>max {Math.round(trip.maxSpeedKmh)} km/h</span>
                      </>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>
    </>
  );
};
