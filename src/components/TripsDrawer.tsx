import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { LibraryMetadata, TripBookmark, TripSummary } from '../types/ipc';
import { getTripDisplayName, getTripNote } from '../player/libraryHelpers';
import { formatDuration, formatTripClockLabel, formatWibTime } from '../player/tripClock';
import {
  buildIncidentMediaUrl,
  findActiveIncidentIndex,
  formatDateGroupLabel,
  getLocalDateKey,
  type TripIncident,
} from '../player/incidents';

export type DrawerTab = 'trips' | 'incidents' | 'bookmarks';
type IncidentFilter = 'all' | 'photo' | 'bump';

export interface TripsDrawerProps {
  open: boolean;
  activeTab: DrawerTab;
  onTabChange: (tab: DrawerTab) => void;
  trips: TripSummary[];
  library: LibraryMetadata;
  activeTripId: string | null;
  activeTripStartLocalIso: string | null;
  activeTripIncidents: TripIncident[];
  activeTripBookmarks: TripBookmark[];
  currentTimeSec: number;
  mediaBaseUrl: string;
  mediaToken: string;
  onSelectTrip: (tripId: string) => void;
  onJumpToIncident: (incident: TripIncident) => void;
  onJumpToBookmark: (bookmark: TripBookmark) => void;
  onDeleteBookmark: (bookmarkId: string) => void;
  onClose: () => void;
}

export const TripsDrawer: React.FC<TripsDrawerProps> = ({
  open,
  activeTab,
  onTabChange,
  trips,
  library,
  activeTripId,
  activeTripStartLocalIso,
  activeTripIncidents,
  activeTripBookmarks,
  currentTimeSec,
  mediaBaseUrl,
  mediaToken,
  onSelectTrip,
  onJumpToIncident,
  onJumpToBookmark,
  onDeleteBookmark,
  onClose,
}) => {
  const [incidentsOnly, setIncidentsOnly] = useState(false);
  const [incidentFilter, setIncidentFilter] = useState<IncidentFilter>('all');
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, boolean>>({});
  const openerRef = useRef<HTMLElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (open) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      closeBtnRef.current?.focus();
    } else if (openerRef.current) {
      openerRef.current.focus();
      openerRef.current = null;
    }
  }, [open]);

  const bookmarkCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const bm of library.bookmarks) {
      map.set(bm.tripKey, (map.get(bm.tripKey) ?? 0) + 1);
    }
    return map;
  }, [library.bookmarks]);

  const activePhotoCount = useMemo(
    () => activeTripIncidents.filter((i) => i.kind === 'photo').length,
    [activeTripIncidents],
  );
  const activeBumpCount = activeTripIncidents.length - activePhotoCount;

  const groupedTrips = useMemo(() => {
    const filtered = trips.filter((trip) => {
      if (!incidentsOnly) return true;
      if (trip.id === activeTripId) {
        return activeTripIncidents.length > 0;
      }
      return (trip.photoPinCount ?? 0) + (trip.bumpEventCount ?? 0) > 0;
    });

    const sorted = [...filtered].sort((a, b) =>
      b.startLocalIso.localeCompare(a.startLocalIso),
    );

    const groups: Array<{ dateKey: string; label: string; trips: TripSummary[] }> = [];
    for (const trip of sorted) {
      const dateKey = getLocalDateKey(trip.startLocalIso);
      const last = groups[groups.length - 1];
      if (last && last.dateKey === dateKey) {
        last.trips.push(trip);
      } else {
        groups.push({ dateKey, label: formatDateGroupLabel(dateKey), trips: [trip] });
      }
    }
    return groups;
  }, [trips, incidentsOnly, activeTripId, activeTripIncidents.length]);

  const filteredIncidents = useMemo(() => {
    if (incidentFilter === 'all') return activeTripIncidents;
    return activeTripIncidents.filter((i) => i.kind === incidentFilter);
  }, [activeTripIncidents, incidentFilter]);

  const activeIncidentId = useMemo(() => {
    const idx = findActiveIncidentIndex(activeTripIncidents, currentTimeSec, 3);
    return idx >= 0 ? activeTripIncidents[idx].id : null;
  }, [activeTripIncidents, currentTimeSec]);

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
        role="dialog"
        aria-modal="true"
        aria-label="Trips and incidents drawer"
        className="fixed bottom-[84px] left-2 top-[60px] z-50 flex w-[336px] max-w-[85vw] flex-col overflow-hidden rounded-[14px] border border-white/[0.09] bg-[#0b0d11]/95 text-zinc-100 shadow-2xl backdrop-blur-xl"
      >
        {/* Header with segmented tabs */}
        <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-3 py-2.5">
          <div
            className="flex flex-1 items-center rounded-lg border border-white/[0.08] bg-black/40 p-0.5"
            role="tablist"
            aria-label="Drawer sections"
            onKeyDown={(e) => {
              const order: DrawerTab[] = ['trips', 'incidents', 'bookmarks'];
              const idx = order.indexOf(activeTab);
              if (e.key === 'ArrowRight') {
                e.preventDefault();
                onTabChange(order[(idx + 1) % order.length]);
              } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                onTabChange(order[(idx - 1 + order.length) % order.length]);
              }
            }}
          >
            <button
              id="drawer-tab-trips"
              type="button"
              role="tab"
              aria-selected={activeTab === 'trips'}
              aria-controls="drawer-panel-content"
              onClick={() => onTabChange('trips')}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold transition ${
                activeTab === 'trips'
                  ? 'bg-amber-400 text-zinc-950 shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <span>Trips</span>
              <span
                className={`rounded px-1 text-[10px] tabular-nums ${
                  activeTab === 'trips'
                    ? 'bg-zinc-950/20 text-zinc-950'
                    : 'bg-zinc-800 text-zinc-300'
                }`}
              >
                {trips.length}
              </span>
            </button>
            <button
              id="drawer-tab-incidents"
              type="button"
              role="tab"
              aria-selected={activeTab === 'incidents'}
              aria-controls="drawer-panel-content"
              onClick={() => onTabChange('incidents')}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold transition ${
                activeTab === 'incidents'
                  ? 'bg-amber-400 text-zinc-950 shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <span>Events</span>
              <span
                className={`rounded px-1 text-[10px] tabular-nums ${
                  activeTab === 'incidents'
                    ? 'bg-zinc-950/20 text-zinc-950'
                    : 'bg-zinc-800 text-zinc-300'
                }`}
              >
                {activeTripIncidents.length}
              </span>
            </button>
            <button
              id="drawer-tab-bookmarks"
              type="button"
              role="tab"
              aria-selected={activeTab === 'bookmarks'}
              aria-controls="drawer-panel-content"
              onClick={() => onTabChange('bookmarks')}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold transition ${
                activeTab === 'bookmarks'
                  ? 'bg-sky-400 text-zinc-950 shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <span>Saved</span>
              <span
                className={`rounded px-1 text-[10px] tabular-nums ${
                  activeTab === 'bookmarks'
                    ? 'bg-zinc-950/20 text-zinc-950'
                    : 'bg-zinc-800 text-zinc-300'
                }`}
              >
                {activeTripBookmarks.length}
              </span>
            </button>
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            className="rounded p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
            aria-label="Close drawer"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* Sub-bar filter controls */}
        {activeTab === 'trips' ? (
          <div className="flex items-center justify-between border-b border-white/[0.08] bg-black/25 px-3 py-2">
            <span className="text-[11px] text-zinc-400">Newest first</span>
            <button
              type="button"
              aria-pressed={incidentsOnly}
              onClick={() => setIncidentsOnly((v) => !v)}
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                incidentsOnly
                  ? 'border-amber-400/70 bg-amber-400/15 text-amber-200'
                  : 'border-white/[0.09] bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Incidents only
            </button>
          </div>
        ) : activeTab === 'incidents' ? (
          <div className="flex items-center gap-1 border-b border-white/[0.08] bg-black/25 px-3 py-2" role="group" aria-label="Filter trip events">
            {(
              [
                { id: 'all', label: `All (${activeTripIncidents.length})` },
                { id: 'photo', label: `Photos (${activePhotoCount})` },
                { id: 'bump', label: `Bumps (${activeBumpCount})` },
              ] as const
            ).map((opt) => {
              const active = incidentFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setIncidentFilter(opt.id)}
                  className={`rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums transition ${
                    active
                      ? 'border-zinc-200 bg-zinc-200 text-zinc-950'
                      : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="flex items-center justify-between border-b border-white/[0.08] bg-black/25 px-3 py-2">
            <span className="text-[11px] text-zinc-400">Trip bookmarks</span>
            <span className="font-mono text-[10px] text-sky-300">Press B to add</span>
          </div>
        )}

        {/* Scrollable body */}
        <div
          id="drawer-panel-content"
          role="tabpanel"
          aria-labelledby={`drawer-tab-${activeTab}`}
          className="flex-1 overflow-y-auto"
        >
          {activeTab === 'trips' ? (
            trips.length === 0 ? (
              <div className="m-3 rounded-lg border border-dashed border-zinc-800 p-6 text-center text-xs text-zinc-400">
                No trips loaded yet. Insert a DDPAI SD card or open a DCIM folder.
              </div>
            ) : groupedTrips.length === 0 ? (
              <div className="m-3 rounded-lg border border-dashed border-zinc-800 p-6 text-center text-xs text-zinc-400">
                No trips with flagged incidents.
              </div>
            ) : (
              groupedTrips.map((group) => (
                <div key={group.dateKey}>
                  <div className="sticky top-0 z-10 border-b border-white/[0.08] bg-[#0b0d11]/95 px-4 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 backdrop-blur-sm">
                    {group.label}
                  </div>
                  <div className="divide-y divide-white/[0.06]">
                    {group.trips.map((trip) => {
                      const active = trip.id === activeTripId;
                      const photoCount = active
                        ? activePhotoCount
                        : (trip.photoPinCount ?? 0);
                      const bumpCount = active
                        ? activeBumpCount
                        : (trip.bumpEventCount ?? 0);
                      const bmCount = bookmarkCounts.get(trip.startLocalIso) ?? 0;
                      const displayName = getTripDisplayName(trip, library);
                      const note = getTripNote(trip, library);
                      return (
                        <button
                          key={trip.id}
                          type="button"
                          aria-current={active ? 'true' : undefined}
                          onClick={() => onSelectTrip(trip.id)}
                          className={`w-full px-4 py-3 text-left transition ${
                            active
                              ? 'bg-amber-500/12 ring-1 ring-inset ring-amber-400/30'
                              : 'hover:bg-zinc-900/80'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-semibold text-zinc-100">
                              {displayName}
                            </span>
                            <span
                              className={`shrink-0 text-[11px] font-medium tabular-nums ${
                                trip.hasGps ? 'text-zinc-200' : 'text-zinc-500'
                              }`}
                            >
                              {trip.hasGps ? `${trip.distanceKm.toFixed(1)} km` : 'No GPS'}
                            </span>
                          </div>

                          <div className="mt-0.5 font-mono text-[11px] tabular-nums text-zinc-400">
                            {formatTripClockLabel(trip.startLocalIso)}
                          </div>

                          {note && (
                            <p className="mt-1 truncate text-[11px] text-zinc-400">{note}</p>
                          )}

                          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] tabular-nums text-zinc-400">
                            <span>{formatDuration(trip.durationSec)}</span>
                            <span>
                              {trip.clipCount} clip{trip.clipCount === 1 ? '' : 's'}
                            </span>
                            {trip.hasGps && (
                              <span>max {Math.round(trip.maxSpeedKmh)} km/h</span>
                            )}
                          </div>

                          {(photoCount > 0 || bumpCount > 0 || bmCount > 0) && (
                            <div className="mt-2 flex flex-wrap items-center gap-1.5">
                              {photoCount > 0 && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-rose-300">
                                  <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
                                  {photoCount} photo{photoCount === 1 ? '' : 's'}
                                </span>
                              )}
                              {bumpCount > 0 && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-amber-300">
                                  <span className="h-1.5 w-1.5 rotate-45 bg-amber-400" />
                                  {bumpCount} bump{bumpCount === 1 ? '' : 's'}
                                </span>
                              )}
                              {bmCount > 0 && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-sky-300">
                                  <span className="h-1.5 w-1.5 rounded-[1px] bg-sky-400" />
                                  {bmCount} saved
                                </span>
                              )}
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )
          ) : activeTab === 'incidents' ? (
            filteredIncidents.length === 0 ? (
            <div className="m-3 rounded-lg border border-dashed border-zinc-800 p-6 text-center text-xs text-zinc-400">
              {activeTripIncidents.length === 0
                ? 'No photo pins or G-sensor bumps detected in this trip.'
                : 'No incidents match this filter.'}
            </div>
          ) : (
            <div className="divide-y divide-zinc-800/70">
              {filteredIncidents.map((inc) => {
                const isActive = inc.id === activeIncidentId;
                const isPhoto = inc.kind === 'photo';
                const thumbRel = inc.frontPhotoRelPath ?? inc.rearPhotoRelPath;
                const thumbUrl = buildIncidentMediaUrl(mediaBaseUrl, mediaToken, thumbRel);
                const wibLabel = activeTripStartLocalIso
                  ? formatWibTime(activeTripStartLocalIso, inc.tSec)
                  : formatDuration(inc.tSec);
                return (
                  <button
                    key={inc.id}
                    type="button"
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => onJumpToIncident(inc)}
                    className={`flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left transition ${
                      isActive
                        ? isPhoto
                          ? 'bg-rose-500/12 ring-1 ring-inset ring-rose-400/30'
                          : 'bg-amber-500/12 ring-1 ring-inset ring-amber-400/30'
                        : 'hover:bg-zinc-900/80'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`inline-block shrink-0 ${
                            isPhoto
                              ? 'h-2 w-2 rounded-full bg-rose-400'
                              : 'h-2 w-2 rotate-45 bg-amber-400'
                          }`}
                        />
                        <span className="truncate text-xs font-semibold text-zinc-100">
                          {inc.label}
                        </span>
                      </div>

                      <div className="mt-1 flex items-center gap-2 font-mono text-[11px] tabular-nums text-zinc-300">
                        <span>{wibLabel}</span>
                        <span className="text-zinc-400">@{formatDuration(inc.tSec)}</span>
                      </div>

                      <div className="mt-1 flex items-center gap-2 text-[10px] font-medium tabular-nums text-zinc-400">
                        {inc.peakG !== null && (
                          <span className="text-amber-300">{inc.peakG.toFixed(2)}g</span>
                        )}
                        {inc.speedKmh !== null && (
                          <span>{Math.round(inc.speedKmh)} km/h</span>
                        )}
                      </div>
                    </div>

                    {isPhoto && thumbUrl && !brokenThumbs[thumbUrl] && (
                      <img
                        src={thumbUrl}
                        alt={inc.label}
                        loading="lazy"
                        onError={() =>
                          setBrokenThumbs((prev) => ({ ...prev, [thumbUrl]: true }))
                        }
                        className="h-8 w-14 shrink-0 rounded border border-zinc-700/80 bg-zinc-900 object-cover"
                      />
                    )}
                    {isPhoto && thumbUrl && brokenThumbs[thumbUrl] && (
                      <div
                        className="flex h-8 w-14 shrink-0 items-center justify-center rounded border border-zinc-700/80 bg-zinc-900 text-[9px] text-zinc-400"
                        aria-hidden="true"
                      >
                        —
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )
          ) : activeTripBookmarks.length === 0 ? (
            <div className="m-3 rounded-lg border border-dashed border-zinc-800 p-6 text-center text-xs text-zinc-400">
              No bookmarks saved on this trip yet. Press <kbd className="rounded bg-zinc-800 px-1 font-mono text-[10px] text-zinc-300">B</kbd> or click Bookmark on the timeline.
            </div>
          ) : (
            <div className="divide-y divide-zinc-800/70">
              {activeTripBookmarks.map((bm) => {
                const wibLabel = activeTripStartLocalIso
                  ? formatWibTime(activeTripStartLocalIso, bm.tSec)
                  : formatDuration(bm.tSec);
                return (
                  <div
                    key={bm.id}
                    className="flex items-center justify-between gap-2 px-3.5 py-2.5 transition hover:bg-zinc-900/80"
                  >
                    <button
                      type="button"
                      onClick={() => onJumpToBookmark(bm)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="h-2 w-2 shrink-0 rounded-[2px] bg-sky-400" />
                        <span className="truncate text-xs font-semibold text-zinc-100">
                          {bm.label}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] tabular-nums text-zinc-400">
                        <span className="text-sky-300">{wibLabel}</span>
                        <span>@{formatDuration(bm.tSec)}</span>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteBookmark(bm.id)}
                      className="shrink-0 rounded p-1 text-zinc-400 transition hover:bg-red-500/15 hover:text-red-300"
                      aria-label={`Delete bookmark ${bm.label}`}
                      title="Delete bookmark"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>
    </>
  );
};
