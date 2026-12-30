import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CatalogIncident,
  DriveCatalog,
  LibraryMetadata,
  TripSummary,
} from '../types/ipc';
import { getTripDisplayName, getTripNote } from '../player/libraryHelpers';
import {
  getTripRouteColor,
  projectAllTripsToSvgPaths,
  projectRouteToSvgPath,
} from '../player/dashboardMap';
import {
  buildIncidentMediaUrl,
  groupCatalogIncidentsByTrip,
} from '../player/incidents';
import {
  formatDuration,
  formatTripClockLabel,
  formatWibTime,
} from '../player/tripClock';

type DashboardTab = 'overview' | 'incidents';
type IncidentFilter = 'all' | 'photo' | 'bump';

export interface DashboardViewProps {
  catalog: DriveCatalog;
  library: LibraryMetadata;
  activeTripId: string | null;
  bumpThresholdG: number;
  archivingTripId?: string | null;
  archiveNotice?: { kind: 'ok' | 'err'; text: string } | null;
  onDismissArchiveNotice?: () => void;
  onSaveTripMeta?: (tripKey: string, name: string, note: string) => Promise<void>;
  onArchiveTrip?: (trip: TripSummary) => void;
  onOpenTrip: (tripId: string) => void;
  onReplayIncident: (incident: CatalogIncident) => void;
  onExportIncident?: (incident: CatalogIncident) => void;
  onOpenFolder: () => void;
  onCloseDashboard: () => void;
}

const ALL_MAP_W = 560;
const ALL_MAP_H = 260;
const MINI_MAP_W = 240;
const MINI_MAP_H = 72;

function formatTotalHours(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (hrs === 0) return `${mins}m`;
  return `${hrs}h ${String(mins).padStart(2, '0')}m`;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  catalog,
  library,
  activeTripId,
  bumpThresholdG,
  archivingTripId = null,
  archiveNotice = null,
  onDismissArchiveNotice,
  onSaveTripMeta,
  onArchiveTrip,
  onOpenTrip,
  onReplayIncident,
  onExportIncident,
  onOpenFolder,
  onCloseDashboard,
}) => {
  const [tab, setTab] = useState<DashboardTab>('overview');
  const [incidentFilter, setIncidentFilter] = useState<IncidentFilter>('all');
  const [editingTrip, setEditingTrip] = useState<TripSummary | null>(null);
  const [editName, setEditName] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [savingMeta, setSavingMeta] = useState(false);
  const editOpenerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!editingTrip) {
      if (editOpenerRef.current) {
        editOpenerRef.current.focus();
        editOpenerRef.current = null;
      }
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !savingMeta) {
        e.preventDefault();
        setEditingTrip(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingTrip, savingMeta]);

  const sortedTrips = useMemo(
    () =>
      [...catalog.trips].sort((a, b) =>
        b.startLocalIso.localeCompare(a.startLocalIso),
      ),
    [catalog.trips],
  );

  const [highlightedTripId, setHighlightedTripId] = useState<string | null>(
    () => activeTripId ?? sortedTrips[0]?.id ?? null,
  );

  const allIncidents = catalog.incidents ?? [];

  const tripById = useMemo(() => {
    const map = new Map<string, TripSummary>();
    for (const t of catalog.trips) map.set(t.id, t);
    return map;
  }, [catalog.trips]);

  const visibleIncidents = useMemo(
    () =>
      allIncidents.filter(
        (i) => i.kind === 'photo' || (i.peakG ?? 0) >= bumpThresholdG,
      ),
    [allIncidents, bumpThresholdG],
  );

  const summaryStats = useMemo(() => {
    let totalKm = 0;
    let totalSec = 0;
    let maxSpeedKmh = 0;
    for (const t of catalog.trips) {
      totalKm += t.distanceKm;
      totalSec += t.durationSec;
      if (t.maxSpeedKmh > maxSpeedKmh) maxSpeedKmh = t.maxSpeedKmh;
    }
    const photoCount = visibleIncidents.filter((i) => i.kind === 'photo').length;
    const bumpCount = visibleIncidents.length - photoCount;
    return {
      totalKm,
      totalSec,
      maxSpeedKmh,
      photoCount,
      bumpCount,
      totalFlags: visibleIncidents.length,
    };
  }, [catalog.trips, visibleIncidents]);

  const projectedRoutes = useMemo(
    () => projectAllTripsToSvgPaths(sortedTrips, ALL_MAP_W, ALL_MAP_H, 24),
    [sortedTrips],
  );

  const selectedTrip = useMemo(() => {
    if (highlightedTripId) {
      const match = sortedTrips.find((t) => t.id === highlightedTripId);
      if (match) return match;
    }
    return sortedTrips[0] ?? null;
  }, [highlightedTripId, sortedTrips]);

  const spotlightIncidents = useMemo(
    () => visibleIncidents.slice(0, 5),
    [visibleIncidents],
  );

  const filteredIncidents = useMemo(
    () =>
      incidentFilter === 'all'
        ? visibleIncidents
        : visibleIncidents.filter((inc) => inc.kind === incidentFilter),
    [visibleIncidents, incidentFilter],
  );

  const groupedIncidents = useMemo(
    () => groupCatalogIncidentsByTrip(filteredIncidents, catalog.trips),
    [filteredIncidents, catalog.trips],
  );

  const tabPhotoCount = summaryStats.photoCount;
  const tabBumpCount = summaryStats.bumpCount;

  return (
    <div className="absolute inset-0 z-[35] overflow-y-auto bg-[#07080a] text-zinc-100">
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-2 pb-4">
        {/* Dashboard Sub-Tab Bar */}
        <div className="cockpit-surface flex flex-wrap items-center justify-between gap-2 px-3.5 py-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <div
              className="flex items-center rounded-lg border border-white/[0.08] bg-black/40 p-0.5"
              role="tablist"
              aria-label="Dashboard views"
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault();
                  setTab((cur) => (cur === 'overview' ? 'incidents' : 'overview'));
                }
              }}
            >
              <button
                id="dash-tab-overview"
                type="button"
                role="tab"
                aria-selected={tab === 'overview'}
                aria-controls="dash-panel-overview"
                onClick={() => setTab('overview')}
                className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                  tab === 'overview'
                    ? 'bg-amber-400 text-zinc-950 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                Overview
              </button>
              <button
                id="dash-tab-incidents"
                type="button"
                role="tab"
                aria-selected={tab === 'incidents'}
                aria-controls="dash-panel-incidents"
                onClick={() => setTab('incidents')}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-semibold transition ${
                  tab === 'incidents'
                    ? 'bg-amber-400 text-zinc-950 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <span>All Incidents</span>
                <span
                  className={`rounded px-1 font-mono text-[10px] tabular-nums ${
                    tab === 'incidents'
                      ? 'bg-zinc-950/20 text-zinc-950'
                      : 'bg-white/10 text-zinc-300'
                  }`}
                >
                  {visibleIncidents.length}
                </span>
              </button>
            </div>

            <span className="hidden truncate font-mono text-[11px] text-zinc-400 sm:inline">
              {catalog.dcimRoot}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenFolder}
              className="rounded-lg border border-white/[0.09] bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-white/20 hover:bg-white/[0.08] sm:hidden"
            >
              Open Folder
            </button>
            <button
              type="button"
              onClick={onCloseDashboard}
              className="rounded-lg border border-white/[0.09] bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition hover:border-amber-400/50 hover:text-amber-200"
            >
              Resume Player
            </button>
          </div>
        </div>

        {archiveNotice && (
          <div
            role={archiveNotice.kind === 'err' ? 'alert' : 'status'}
            aria-live={archiveNotice.kind === 'err' ? 'assertive' : 'polite'}
            className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs ${
              archiveNotice.kind === 'ok'
                ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                : 'border-red-400/35 bg-red-500/10 text-red-200'
            }`}
          >
            <span className="truncate">{archiveNotice.text}</span>
            {onDismissArchiveNotice && (
              <button
                type="button"
                onClick={onDismissArchiveNotice}
                className="shrink-0 rounded p-1 hover:bg-white/10"
                aria-label="Dismiss notice"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
        )}

        {tab === 'overview' ? (
          <div id="dash-panel-overview" role="tabpanel" aria-labelledby="dash-tab-overview" className="flex flex-col gap-2">
            {/* 4-Metric SD Card Summary Strip */}
            <section className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              <div className="cockpit-surface px-4 py-3">
                <div className="text-[11px] font-medium text-zinc-400">Total Drives</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-bold tabular-nums text-zinc-100">
                    {catalog.trips.length}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                    {catalog.totalClips} clips
                  </span>
                </div>
              </div>

              <div className="cockpit-surface px-4 py-3">
                <div className="text-[11px] font-medium text-zinc-400">Total Distance</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-bold tabular-nums text-zinc-100">
                    {summaryStats.totalKm.toFixed(1)}
                  </span>
                  <span className="font-mono text-[11px] text-zinc-400">km</span>
                </div>
              </div>

              <div className="cockpit-surface px-4 py-3">
                <div className="text-[11px] font-medium text-zinc-400">
                  Drive Time &amp; Peak
                </div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-mono text-2xl font-bold tabular-nums text-zinc-100">
                    {formatTotalHours(summaryStats.totalSec)}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-amber-300">
                    max {Math.round(summaryStats.maxSpeedKmh)} km/h
                  </span>
                </div>
              </div>

              <div className="cockpit-surface px-4 py-3">
                <div className="text-[11px] font-medium text-zinc-400">
                  Flagged Incidents
                </div>
                <div className="mt-1 flex items-center gap-2">
                  <span className="font-mono text-2xl font-bold tabular-nums text-zinc-100">
                    {summaryStats.totalFlags}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-rose-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
                    {summaryStats.photoCount}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-amber-300">
                    <span className="h-1.5 w-1.5 rotate-45 bg-amber-400" />
                    {summaryStats.bumpCount}
                  </span>
                </div>
              </div>
            </section>

            {/* Middle Split: All-Trips Route Map + Incident Spotlight */}
            <section className="grid grid-cols-1 gap-2 lg:grid-cols-12">
              <div className="cockpit-surface flex flex-col overflow-hidden lg:col-span-7">
                <div className="flex items-center justify-between gap-2 border-b border-white/[0.07] px-4 py-2.5">
                  <div>
                    <h2 className="text-xs font-semibold text-zinc-100">
                      All-Trips Route Map
                    </h2>
                    <p className="text-[11px] text-zinc-400">
                      Click any route to highlight or open trip footage
                    </p>
                  </div>
                  {selectedTrip && (
                    <div className="flex shrink-0 items-center gap-2 rounded-full border border-white/10 bg-black/40 px-2.5 py-1 text-[11px]">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: getTripRouteColor(selectedTrip.index) }}
                      />
                      <span className="font-semibold text-zinc-100">
                        {getTripDisplayName(selectedTrip, library)}
                      </span>
                      <span className="font-mono tabular-nums text-zinc-400">
                        {selectedTrip.hasGps
                          ? `${selectedTrip.distanceKm.toFixed(1)} km`
                          : 'No GPS'}
                      </span>
                    </div>
                  )}
                </div>

                <div
                  className="relative h-[260px] w-full overflow-hidden bg-[#090c11]"
                  style={{
                    backgroundImage:
                      'linear-gradient(rgba(255,255,255,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.03) 1px, transparent 1px)',
                    backgroundSize: '32px 32px',
                  }}
                >
                  {projectedRoutes.length > 0 ? (
                    <svg
                      viewBox={`0 0 ${ALL_MAP_W} ${ALL_MAP_H}`}
                      className="h-full w-full"
                      aria-label="All trips route overview map"
                    >
                      {projectedRoutes.map((route) => {
                        const isHi = selectedTrip?.id === route.tripId;
                        const matchedTrip = tripById.get(route.tripId);
                        const routeLabel = matchedTrip
                          ? getTripDisplayName(matchedTrip, library)
                          : route.tripId;
                        return (
                          <path
                            key={route.tripId}
                            role="button"
                            tabIndex={0}
                            aria-label={`Highlight or open ${routeLabel}`}
                            d={route.path}
                            fill="none"
                            stroke={route.color}
                            strokeOpacity={isHi ? 1 : 0.38}
                            strokeWidth={isHi ? 5 : 2.5}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className="cursor-pointer transition-opacity hover:stroke-opacity-100"
                            onClick={() => setHighlightedTripId(route.tripId)}
                            onDoubleClick={() => onOpenTrip(route.tripId)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                onOpenTrip(route.tripId);
                              } else if (e.key === ' ') {
                                e.preventDefault();
                                setHighlightedTripId(route.tripId);
                              }
                            }}
                          />
                        );
                      })}
                      {projectedRoutes.map((route) => {
                        const isHi = selectedTrip?.id === route.tripId;
                        if (!isHi) return null;
                        return (
                          <circle
                            key={`${route.tripId}-start`}
                            cx={route.startX}
                            cy={route.startY}
                            r={5}
                            fill={route.color}
                            stroke="#090c11"
                            strokeWidth={2}
                          />
                        );
                      })}
                    </svg>
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-zinc-400">
                      No GPS route paths indexed on this SD card.
                    </div>
                  )}

                  {selectedTrip && (
                    <button
                      type="button"
                      onClick={() => onOpenTrip(selectedTrip.id)}
                      className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 text-[11px] font-semibold text-zinc-950 shadow transition hover:bg-amber-300"
                    >
                      <span>Open {getTripDisplayName(selectedTrip, library)}</span>
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <polygon points="6,4 20,12 6,20" />
                      </svg>
                    </button>
                  )}
                </div>
              </div>

              <div className="cockpit-surface flex flex-col lg:col-span-5">
                <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-2.5">
                  <div>
                    <h2 className="text-xs font-semibold text-zinc-100">
                      Incident Spotlight
                    </h2>
                    <p className="text-[11px] text-zinc-400">
                      Latest photos &amp; bumps
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTab('incidents')}
                    className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-[11px] font-medium text-amber-300 transition hover:bg-white/[0.08]"
                  >
                    View all
                  </button>
                </div>

                <div className="flex flex-1 flex-col gap-1.5 p-3">
                  {spotlightIncidents.length === 0 ? (
                    <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-white/10 p-6 text-center text-xs text-zinc-400">
                      No flagged photos or bumps on this SD card.
                    </div>
                  ) : (
                    spotlightIncidents.map((inc) => {
                      const isPhoto = inc.kind === 'photo';
                      const matchedTrip = tripById.get(inc.tripId);
                      const tripName = matchedTrip
                        ? getTripDisplayName(matchedTrip, library)
                        : `Trip ${inc.tripIndex + 1}`;
                      return (
                        <div
                          key={inc.id}
                          className="flex w-full items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2 transition hover:border-amber-400/40 hover:bg-amber-400/[0.06]"
                        >
                          <button
                            type="button"
                            onClick={() => onReplayIncident(inc)}
                            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                          >
                            <span
                              className={`h-2.5 w-2.5 shrink-0 ${
                                isPhoto
                                  ? 'rounded-full bg-rose-400'
                                  : 'rotate-45 bg-amber-400'
                              }`}
                            />
                            <div className="min-w-0">
                              <div className="truncate text-xs font-semibold text-zinc-100">
                                {inc.label}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 font-mono text-[10px] tabular-nums text-zinc-400">
                                <span>{tripName}</span>
                                <span>&middot;</span>
                                <span>
                                  {formatWibTime(inc.tripStartLocalIso, inc.tSec)}
                                </span>
                                {inc.speedKmh !== null && (
                                  <>
                                    <span>&middot;</span>
                                    <span>{Math.round(inc.speedKmh)} km/h</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </button>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {onExportIncident && (
                              <button
                                type="button"
                                onClick={() => onExportIncident(inc)}
                                className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-[10px] font-medium text-zinc-300 transition hover:border-amber-400/40 hover:text-amber-200"
                              >
                                Export
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onReplayIncident(inc)}
                              className="rounded-md border border-white/10 bg-black/40 px-2 py-1 font-mono text-[10px] font-semibold text-zinc-200 transition hover:border-amber-400/40"
                            >
                              Play
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </section>

            {/* Recent Trips Grid */}
            <section className="cockpit-surface p-3.5">
              <div className="mb-2.5 flex items-center justify-between px-0.5">
                <h2 className="text-xs font-semibold text-zinc-100">All Trips</h2>
                <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                  {sortedTrips.length} trips &middot; Newest first
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {sortedTrips.map((trip) => {
                  const color = getTripRouteColor(trip.index);
                  const isHi = selectedTrip?.id === trip.id;
                  const miniPath = trip.hasGps
                    ? projectRouteToSvgPath(trip.overviewPath, MINI_MAP_W, MINI_MAP_H, 8)
                    : '';
                  const photoCount = trip.photoPinCount ?? 0;
                  const bumpCount = trip.bumpEventCount ?? 0;
                  const bmCount = library.bookmarks.filter(
                    (b) => b.tripKey === trip.startLocalIso,
                  ).length;
                  const displayName = getTripDisplayName(trip, library);
                  const note = getTripNote(trip, library);
                  const isArchiving = archivingTripId === trip.id;

                  return (
                    <div
                      key={trip.id}
                      onMouseEnter={() => setHighlightedTripId(trip.id)}
                      className={`flex flex-col gap-2 rounded-xl border p-3 text-left transition ${
                        isHi
                          ? 'border-amber-400/60 bg-amber-400/[0.06]'
                          : 'border-white/[0.07] bg-[#11141a] hover:border-white/20 hover:bg-[#151922]'
                      }`}
                    >
                      <button
                        type="button"
                        onFocus={() => setHighlightedTripId(trip.id)}
                        onClick={() => onOpenTrip(trip.id)}
                        className="flex flex-col gap-2.5 text-left"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ backgroundColor: color }}
                              />
                              <span className="truncate text-xs font-semibold text-zinc-100">
                                {displayName}
                              </span>
                            </div>
                            <div className="mt-0.5 font-mono text-[10px] tabular-nums text-zinc-400">
                              {formatTripClockLabel(trip.startLocalIso)}
                            </div>
                          </div>
                          <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-zinc-100">
                            {trip.hasGps ? `${trip.distanceKm.toFixed(1)} km` : 'No GPS'}
                          </span>
                        </div>

                        {note && (
                          <p className="truncate text-[11px] text-zinc-400">{note}</p>
                        )}

                        <div className="h-[72px] w-full overflow-hidden rounded-lg border border-white/[0.06] bg-[#090c11]">
                          {miniPath ? (
                            <svg
                              viewBox={`0 0 ${MINI_MAP_W} ${MINI_MAP_H}`}
                              className="h-full w-full"
                              aria-hidden="true"
                            >
                              <path
                                d={miniPath}
                                fill="none"
                                stroke={color}
                                strokeOpacity={0.22}
                                strokeWidth={6}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                              <path
                                d={miniPath}
                                fill="none"
                                stroke={color}
                                strokeWidth={2.25}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </svg>
                          ) : (
                            <div className="flex h-full items-center justify-center text-[10px] text-zinc-400">
                              No GPS track
                            </div>
                          )}
                        </div>
                      </button>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-mono text-[10px] tabular-nums text-zinc-400">
                          <span>{formatDuration(trip.durationSec)}</span>
                          <span>&middot;</span>
                          <span>{trip.clipCount} clips</span>
                          {trip.hasGps && (
                            <>
                              <span>&middot;</span>
                              <span>max {Math.round(trip.maxSpeedKmh)}</span>
                            </>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          {photoCount > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-rose-300">
                              <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
                              {photoCount}
                            </span>
                          )}
                          {bumpCount > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-amber-300">
                              <span className="h-1.5 w-1.5 rotate-45 bg-amber-400" />
                              {bumpCount}
                            </span>
                          )}
                          {bmCount > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-sky-300">
                              <span className="h-1.5 w-1.5 rounded-[1px] bg-sky-400" />
                              {bmCount}
                            </span>
                          )}
                          {photoCount === 0 && bumpCount === 0 && bmCount === 0 && (
                            <span className="text-[10px] text-zinc-400">Clean</span>
                          )}
                        </div>
                      </div>

                      {(onSaveTripMeta || onArchiveTrip) && (
                        <div className="flex items-center justify-end gap-1.5 border-t border-white/[0.06] pt-2">
                          {onSaveTripMeta && (
                            <button
                              type="button"
                              onClick={(e) => {
                                editOpenerRef.current = e.currentTarget;
                                setEditError(null);
                                setEditingTrip(trip);
                                setEditName(library.tripNames[trip.startLocalIso] ?? '');
                                setEditNote(library.tripNotes[trip.startLocalIso] ?? '');
                              }}
                              className="rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[10px] font-medium text-zinc-300 transition hover:border-amber-400/40 hover:text-amber-200"
                            >
                              Note
                            </button>
                          )}
                          {onArchiveTrip && (
                            <button
                              type="button"
                              disabled={archivingTripId !== null}
                              onClick={() => onArchiveTrip(trip)}
                              className="rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[10px] font-medium text-zinc-300 transition hover:border-sky-400/40 hover:text-sky-200 disabled:opacity-50"
                            >
                              {isArchiving ? 'Archiving…' : 'Archive'}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        ) : (
          /* All Incidents Sub-Tab: Compact Trip-Grouped List */
          <div id="dash-panel-incidents" role="tabpanel" aria-labelledby="dash-tab-incidents" className="flex flex-col gap-2">
            <section className="cockpit-surface flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
              <div
                className="flex items-center rounded-lg border border-white/[0.08] bg-black/40 p-0.5 text-xs"
                role="group"
                aria-label="Filter incidents by type"
              >
                {(
                  [
                    {
                      id: 'all',
                      label: `All (${tabPhotoCount + tabBumpCount})`,
                      activeClass: 'bg-amber-400 text-zinc-950',
                    },
                    {
                      id: 'photo',
                      label: `Photos (${tabPhotoCount})`,
                      activeClass: 'bg-rose-400 text-zinc-950',
                    },
                    {
                      id: 'bump',
                      label: `Bumps (${tabBumpCount})`,
                      activeClass: 'bg-amber-400 text-zinc-950',
                    },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={incidentFilter === opt.id}
                    onClick={() => setIncidentFilter(opt.id)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-semibold tabular-nums transition ${
                      incidentFilter === opt.id
                        ? opt.activeClass
                        : 'text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                {filteredIncidents.length} event{filteredIncidents.length === 1 ? '' : 's'}
                {' '}&middot;{' '}
                {groupedIncidents.length} trip{groupedIncidents.length === 1 ? '' : 's'}
              </span>
            </section>

            {filteredIncidents.length === 0 ? (
              <section className="cockpit-surface p-3.5">
                <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/10 p-12 text-center text-xs text-zinc-400">
                  <span>
                    {visibleIncidents.length === 0
                      ? 'No flagged photos or bumps on this SD card.'
                      : `No ${incidentFilter === 'photo' ? 'photos' : 'bumps'} found.`}
                  </span>
                  {visibleIncidents.length > 0 && incidentFilter !== 'all' && (
                    <button
                      type="button"
                      onClick={() => setIncidentFilter('all')}
                      className="rounded-lg border border-white/10 bg-white/[0.05] px-3 py-1.5 text-[11px] font-medium text-zinc-200 transition hover:border-amber-400/40 hover:text-amber-200"
                    >
                      Show All
                    </button>
                  )}
                </div>
              </section>
            ) : (
              <div className="flex flex-col gap-2">
                {groupedIncidents.map((group) => {
                  const color = getTripRouteColor(group.tripIndex);
                  const tripName = group.trip
                    ? getTripDisplayName(group.trip, library)
                    : `Trip ${group.tripIndex + 1}`;
                  return (
                    <section key={group.tripId} className="cockpit-surface overflow-hidden">
                      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] bg-black/25 px-3.5 py-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: color }}
                          />
                          <h2 className="truncate text-xs font-semibold text-zinc-100">
                            {tripName}
                          </h2>
                          <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                            {formatTripClockLabel(group.tripStartLocalIso)}
                          </span>
                          <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-zinc-300">
                            {group.incidents.length}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => onOpenTrip(group.tripId)}
                          className="shrink-0 rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition hover:border-amber-400/40 hover:text-amber-200"
                        >
                          Open trip
                        </button>
                      </header>

                      <div className="divide-y divide-white/[0.06]">
                        {group.incidents.map((inc) => {
                          const isPhoto = inc.kind === 'photo';
                          const thumbUrl = buildIncidentMediaUrl(
                            catalog.mediaBaseUrl,
                            catalog.mediaToken,
                            inc.frontPhotoRelPath ?? inc.rearPhotoRelPath,
                          );
                          return (
                            <div
                              key={inc.id}
                              className="flex items-center justify-between gap-3 px-3.5 py-2.5 transition hover:bg-white/[0.03]"
                            >
                              <button
                                type="button"
                                onClick={() => onReplayIncident(inc)}
                                className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left"
                              >
                                {isPhoto ? (
                                  <div className="relative h-11 w-[78px] shrink-0 overflow-hidden rounded-lg border border-white/10 bg-[#050810]">
                                    {thumbUrl ? (
                                      <img
                                        src={thumbUrl}
                                        alt={inc.label}
                                        loading="lazy"
                                        className="h-full w-full object-cover"
                                      />
                                    ) : (
                                      <div className="flex h-full items-center justify-center text-[10px] text-zinc-400">
                                        No preview
                                      </div>
                                    )}
                                    <span className="absolute left-1 top-1 h-2 w-2 rounded-full bg-rose-400 ring-2 ring-black/60" />
                                  </div>
                                ) : (
                                  <div className="flex h-11 w-[78px] shrink-0 items-center justify-center rounded-lg border border-amber-400/20 bg-amber-500/[0.07]">
                                    <span className="h-2.5 w-2.5 rotate-45 bg-amber-400" />
                                  </div>
                                )}

                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2">
                                    <span className="truncate text-xs font-semibold text-zinc-100">
                                      {inc.label}
                                    </span>
                                    <span
                                      className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                                        isPhoto
                                          ? 'bg-rose-500/15 text-rose-300'
                                          : 'bg-amber-500/15 text-amber-300'
                                      }`}
                                    >
                                      {isPhoto ? 'Photo' : 'Bump'}
                                    </span>
                                  </div>
                                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-[11px] tabular-nums text-zinc-400">
                                    <span>{formatWibTime(inc.tripStartLocalIso, inc.tSec)}</span>
                                    <span>@{formatDuration(inc.tSec)}</span>
                                    {inc.speedKmh !== null && (
                                      <span>{Math.round(inc.speedKmh)} km/h</span>
                                    )}
                                  </div>
                                </div>
                              </button>

                              <div className="flex shrink-0 items-center gap-1.5">
                                {onExportIncident && (
                                  <button
                                    type="button"
                                    onClick={() => onExportIncident(inc)}
                                    className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition hover:border-amber-400/40 hover:text-amber-200"
                                  >
                                    Export
                                  </button>
                                )}
                                <button
                                  type="button"
                                  tabIndex={-1}
                                  onClick={() => onReplayIncident(inc)}
                                  className="rounded-lg bg-amber-400/90 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-amber-300"
                                >
                                  Play
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {editingTrip && onSaveTripMeta && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Edit trip name and notes"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingMeta) {
              setEditingTrip(null);
            }
          }}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (savingMeta) return;
              setSavingMeta(true);
              setEditError(null);
              try {
                await onSaveTripMeta(editingTrip.startLocalIso, editName, editNote);
                setEditingTrip(null);
              } catch (err) {
                setEditError(err instanceof Error ? err.message : String(err));
              } finally {
                setSavingMeta(false);
              }
            }}
            className="w-full max-w-md rounded-2xl border border-white/15 bg-[#0e1117] p-5 shadow-2xl"
          >
            <h3 className="text-sm font-semibold text-zinc-100">
              Trip {editingTrip.index + 1} Details
            </h3>
            <p className="mt-0.5 font-mono text-[11px] text-zinc-400">
              {formatTripClockLabel(editingTrip.startLocalIso)}
            </p>
            <label className="mt-4 block text-[11px] font-medium text-zinc-300">
              <span className="flex items-center justify-between">
                <span>Custom Name</span>
                <span className="font-mono text-[10px] text-zinc-400 tabular-nums">{editName.length}/80</span>
              </span>
              <input
                type="text"
                maxLength={80}
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                placeholder={`Trip ${editingTrip.index + 1}`}
                autoFocus
                className="mt-1 w-full rounded-lg border border-white/10 bg-black/50 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-400 focus-visible:ring-2 focus-visible:ring-amber-400/70"
              />
            </label>
            <label className="mt-3 block text-[11px] font-medium text-zinc-300">
              <span className="flex items-center justify-between">
                <span>Notes</span>
                <span className="font-mono text-[10px] text-zinc-400 tabular-nums">{editNote.length}/1000</span>
              </span>
              <textarea
                rows={4}
                maxLength={1000}
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
                placeholder="Road conditions, incidents, reminders…"
                className="mt-1 w-full resize-none rounded-lg border border-white/10 bg-black/50 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-400 focus-visible:ring-2 focus-visible:ring-amber-400/70"
              />
            </label>
            {editError && (
              <p role="alert" className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">
                {editError}
              </p>
            )}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingTrip(null)}
                className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingMeta}
                className="rounded-lg bg-amber-400 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
              >
                {savingMeta ? 'Saving…' : 'Save'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
