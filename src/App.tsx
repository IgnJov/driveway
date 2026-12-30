import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import appIconUrl from './assets/app-icon.png';
import { pickArchiveFolder, pickDcimFolder, pickExportPath, tauriClient } from './api/tauriClient';
import { ConfigurePopover } from './components/ConfigurePopover';
import { DashboardView } from './components/DashboardView';
import { HeaderBar } from './components/HeaderBar';
import { getSplashStatusText, SplashScreen } from './components/SplashScreen';
import { TimelineBar } from './components/TimelineBar';
import { TripsDrawer, type DrawerTab } from './components/TripsDrawer';
import { VideoStage, type PipPosition, type TelemetryHud } from './components/VideoStage';
import { useAppUpdater } from './hooks/useAppUpdater';
import {
  useKeyboardShortcuts,
  type CameraMode,
  type LayoutMode,
} from './hooks/useKeyboardShortcuts';
import {
  DualPlayerEngine,
  type DualPlayerSlots,
  type PlaybackSpeed,
  type PlayerState,
} from './player/DualPlayerEngine';
import {
  buildDefaultExportFilename,
  clampExportRange,
  setExportRangeEnd,
  setExportRangeStart,
  type ExportRange,
} from './player/exportRange';
import { pickHotplugDrive, shouldPollHotplug } from './player/hotplug';
import {
  buildTripIncidents,
  stepIncident,
  type TripIncident,
} from './player/incidents';
import {
  EMPTY_LIBRARY,
  formatBytes,
  getTripBookmarks,
  getTripDisplayName,
} from './player/libraryHelpers';
import { OvercookedViewport } from './scene/OvercookedViewport';
import type {
  AppSettings,
  CatalogIncident,
  DriveCatalog,
  ExportClipChannel,
  LibraryMetadata,
  OsmCellData,
  TripBookmark,
  TripDetail,
  TripSummary,
} from './types/ipc';

const DEFAULT_SETTINGS: AppSettings = {
  layout: 'footage',
  splitPct: 68,
  pipPos: 'tr',
  carStyle: 'van',
  lightingMood: 'auto',
  cameraMode: 'isometric',
  tiltShiftEnabled: true,
  bumpThresholdG: 0.35,
  lastDcimRoot: null,
  mapQuality: 'full',
  streamQuality: '1080p',
};

const INITIAL_PLAYER_STATE: PlayerState = {
  tripId: null,
  tripDurationSec: 0,
  currentTimeSec: 0,
  playing: false,
  speed: 1,
  swapped: false,
  rearEnabled: true,
  rearPausedForSpeed: false,
  mediaDisconnected: false,
  activeClipIndex: 0,
  clipCount: 0,
  activeClipId: null,
  activeFrontSlot: 'A',
  activeRearSlot: 'A',
  frontStreamStartSec: 0,
  rearStreamStartSec: 0,
  preloadedClipIndex: null,
  errorMessage: null,
  frontBuffering: false,
  rearBuffering: false,
  hasRearClip: false,
  streamQuality: '1080p',
};

const LAYOUT_ORDER: LayoutMode[] = ['footage', 'cinema', 'map'];

function normalizeLayout(value: string): LayoutMode {
  if (value === 'cinema' || value === 'map' || value === 'footage') return value;
  return 'footage';
}

function normalizePipPos(value: string): PipPosition {
  if (value === 'tr' || value === 'tl' || value === 'off') return value;
  return 'tr';
}

function normalizeCameraMode(value: string): CameraMode {
  if (value === 'isometric' || value === 'arcade' || value === 'overview') return value;
  return 'isometric';
}

function findNewestTrip(trips: TripSummary[]): TripSummary | null {
  if (trips.length === 0) return null;
  let newest = trips[0];
  for (let i = 1; i < trips.length; i++) {
    if (trips[i].startLocalIso >= newest.startLocalIso) {
      newest = trips[i];
    }
  }
  return newest;
}

function sampleTelemetryHud(detail: TripDetail | null, tSec: number): TelemetryHud {
  if (!detail || !detail.summary.hasGps || detail.gpsSamples.length === 0) {
    return { speedKmh: 0, hasGps: false };
  }
  const samples = detail.gpsSamples;
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (samples[mid].tSec <= tSec) lo = mid;
    else hi = mid - 1;
  }
  const s = samples[lo];
  return {
    speedKmh: s.valid ? s.speedKmh : 0,
    headingDeg: s.valid ? s.headingDeg : undefined,
    hasGps: s.valid,
  };
}

export default function App() {
  const updater = useAppUpdater();
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [library, setLibrary] = useState<LibraryMetadata>(EMPTY_LIBRARY);
  const [bookmarkComposerOpen, setBookmarkComposerOpen] = useState(false);
  const [archivingTripId, setArchivingTripId] = useState<string | null>(null);
  const [archiveNotice, setArchiveNotice] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);

  const [catalog, setCatalog] = useState<DriveCatalog | null>(null);
  const [activeTripDetail, setActiveTripDetail] = useState<TripDetail | null>(null);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const [showDashboard, setShowDashboard] = useState(true);
  const [bootDone, setBootDone] = useState(false);
  const [splashVisible, setSplashVisible] = useState(true);
  const [splashFading, setSplashFading] = useState(false);
  const [tripsDrawerOpen, setTripsDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('trips');
  const [configureOpen, setConfigureOpen] = useState(false);
  const [exportRange, setExportRange] = useState<ExportRange | null>(null);
  const [exportChannel, setExportChannel] = useState<ExportClipChannel>('front');
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);

  const [playerState, setPlayerState] = useState<PlayerState>(INITIAL_PLAYER_STATE);

  const engineRef = useRef<DualPlayerEngine | null>(null);
  const pendingTripLoadRef = useRef<{
    detail: TripDetail;
    baseUrl: string;
    token: string;
    seekSec?: number;
    autoPlay?: boolean;
  } | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const bootStartMsRef = useRef<number>(Date.now());
  const prevCameraModeRef = useRef<CameraMode>('isometric');
  const osmMemoryCacheRef = useRef<Map<string, OsmCellData>>(new Map());
  const osmInflightRef = useRef<Map<string, Promise<OsmCellData>>>(new Map());
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);
  settingsRef.current = settings;

  const scheduleSaveSettings = useCallback((next: AppSettings) => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      tauriClient.saveSettings(next).catch((err) => {
        console.warn('Failed to persist settings:', err);
      });
    }, 300);
  }, []);

  const updateSettings = useCallback(
    (patch: Partial<AppSettings>) => {
      setSettings((prev) => {
        const next: AppSettings = {
          ...prev,
          ...patch,
          splitPct:
            patch.splitPct !== undefined
              ? Math.max(40, Math.min(82, Math.round(patch.splitPct)))
              : prev.splitPct,
        };
        scheduleSaveSettings(next);
        return next;
      });
    },
    [scheduleSaveSettings],
  );

  // Keep rear video channel in sync with pipPos setting
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setRearEnabled(settings.pipPos !== 'off');
  }, [settings.pipPos]);

  // Keep active hero stream quality in sync with streamQuality setting
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setStreamQuality(settings.streamQuality);
  }, [settings.streamQuality]);

  // Load a specific trip into state + DualPlayerEngine
  const selectTrip = useCallback(
    async (
      tripId: string,
      overrideCatalog?: DriveCatalog,
      opts?: {
        seekSec?: number;
        autoPlay?: boolean;
        hideDashboard?: boolean;
        exportRange?: ExportRange | null;
      },
    ) => {
      const cat = overrideCatalog ?? catalog;
      if (!cat) return;
      try {
        const engine = engineRef.current;
        const alreadyLoaded =
          activeTripDetail?.summary.id === tripId &&
          engine?.getState().tripId === tripId;

        if (opts?.hideDashboard) {
          setShowDashboard(false);
        }
        setTripsDrawerOpen(false);

        if (opts?.exportRange !== undefined) {
          setExportRange(opts.exportRange);
          setExportStatus(null);
        } else if (!alreadyLoaded) {
          setExportRange(null);
          setExportStatus(null);
        }

        if (alreadyLoaded && engine) {
          if (opts?.seekSec !== undefined) {
            engine.seek(opts.seekSec);
          }
          if (opts?.autoPlay) {
            engine.play();
          }
          return;
        }

        const detail = await tauriClient.getTripDetail(tripId);
        setActiveTripDetail(detail);
        if (opts?.exportRange !== undefined && !detail.clips.some((c) => Boolean(c.rearRelPath))) {
          setExportChannel('front');
        }
        if (engine) {
          engine.setStreamQuality(settingsRef.current.streamQuality);
          engine.loadTrip(detail, cat.mediaBaseUrl, cat.mediaToken);
          engine.setRearEnabled(settingsRef.current.pipPos !== 'off');
          if (opts?.seekSec !== undefined) {
            engine.seek(opts.seekSec);
          }
          if (opts?.autoPlay) {
            engine.play();
          }
        } else {
          pendingTripLoadRef.current = {
            detail,
            baseUrl: cat.mediaBaseUrl,
            token: cat.mediaToken,
            seekSec: opts?.seekSec,
            autoPlay: opts?.autoPlay,
          };
        }
      } catch (err) {
        console.error('Failed to load trip detail:', err);
        setCatalogError(
          err instanceof Error ? err.message : String(err),
        );
      }
    },
    [catalog, activeTripDetail],
  );

  // Load DCIM catalog from a given root path
  const openCatalogFromPath = useCallback(
    async (dcimRoot: string) => {
      setLoadingCatalog(true);
      setCatalogError(null);
      try {
        const cat = await tauriClient.loadDcimCatalog(dcimRoot);
        setCatalog(cat);
        setShowDashboard(true);
        osmMemoryCacheRef.current.clear();
        osmInflightRef.current.clear();
        updateSettings({ lastDcimRoot: cat.dcimRoot });

        const newest = findNewestTrip(cat.trips);
        if (newest) {
          await selectTrip(newest.id, cat, { autoPlay: false });
        } else {
          setActiveTripDetail(null);
        }
      } catch (err) {
        setCatalog(null);
        setActiveTripDetail(null);
        setCatalogError(
          err instanceof Error ? err.message : String(err),
        );
      } finally {
        setLoadingCatalog(false);
      }
    },
    [selectTrip, updateSettings],
  );

  // Auto-detect mounted DDPAI SD card (preferring lastDcimRoot if valid)
  const autoDetectAndLoad = useCallback(
    async (loadedSettings: AppSettings) => {
      setLoadingCatalog(true);
      setCatalogError(null);
      try {
        const drives = await tauriClient.detectDcimDrives();
        let target: string | null = null;

        if (loadedSettings.lastDcimRoot) {
          const lastNorm = loadedSettings.lastDcimRoot.toLowerCase();
          const matched = drives.find((d) => d.toLowerCase() === lastNorm);
          if (matched) {
            target = matched;
          } else {
            // Try lastDcimRoot directly (in case user picked a non-drive-root folder)
            try {
              await openCatalogFromPath(loadedSettings.lastDcimRoot);
              return;
            } catch {
              // Fall through to first detected drive
            }
          }
        }

        if (!target && drives.length > 0) {
          target = drives[0];
        }

        if (target) {
          await openCatalogFromPath(target);
        } else {
          setLoadingCatalog(false);
        }
      } catch (err) {
        setCatalogError(err instanceof Error ? err.message : String(err));
        setLoadingCatalog(false);
      }
    },
    [openCatalogFromPath],
  );

  // Initial startup: load persisted settings, then auto-detect DCIM drive
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let loaded = DEFAULT_SETTINGS;
      try {
        loaded = await tauriClient.loadSettings();
      } catch (err) {
        console.warn('Using default settings:', err);
      }
      try {
        const meta = await tauriClient.loadLibraryMetadata();
        if (!cancelled) setLibrary(meta);
      } catch (err) {
        console.warn('Using empty library metadata:', err);
      }
      if (cancelled) return;
      setSettings(loaded);
      settingsRef.current = loaded;
      setSettingsLoaded(true);
      try {
        await autoDetectAndLoad(loaded);
      } finally {
        if (!cancelled) {
          setBootDone(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fade out splash screen cleanly once initial boot finishes (650ms minimum display)
  useEffect(() => {
    if (!bootDone) return;
    const elapsed = Date.now() - bootStartMsRef.current;
    const waitMs = Math.max(0, 650 - elapsed);
    let hideTimer: number | null = null;
    const fadeTimer = window.setTimeout(() => {
      setSplashFading(true);
      hideTimer = window.setTimeout(() => {
        setSplashVisible(false);
      }, 320);
    }, waitMs);
    return () => {
      window.clearTimeout(fadeTimer);
      if (hideTimer !== null) window.clearTimeout(hideTimer);
    };
  }, [bootDone]);

  // Register VideoStage's 4 DOM-stable <video> slots into DualPlayerEngine
  const handleVideoSlotsReady = useCallback((slots: DualPlayerSlots) => {
    if (engineRef.current) return;
    const engine = new DualPlayerEngine(slots);
    engineRef.current = engine;
    engine.subscribe((state) => {
      setPlayerState(state);
    });
    engine.setStreamQuality(settingsRef.current.streamQuality);
    engine.setRearEnabled(settingsRef.current.pipPos !== 'off');

    const pending = pendingTripLoadRef.current;
    if (pending) {
      pendingTripLoadRef.current = null;
      engine.loadTrip(pending.detail, pending.baseUrl, pending.token);
      engine.setRearEnabled(settingsRef.current.pipPos !== 'off');
      if (pending.seekSec !== undefined) {
        engine.seek(pending.seekSec);
      }
      if (pending.autoPlay) {
        engine.play();
      }
    }
  }, []);

  // Cleanup engine + pending save timer on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      engineRef.current?.destroy();
      engineRef.current = null;
    };
  }, []);

  // requestAnimationFrame loop driving DualPlayerEngine clock -> Timeline & 3D Viewport
  useEffect(() => {
    let rafId = 0;
    const step = () => {
      const engine = engineRef.current;
      if (engine) {
        const st = engine.getState();
        if (st.playing && !st.mediaDisconnected) {
          engine.tick();
        }
      }
      rafId = window.requestAnimationFrame(step);
    };
    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const handleOpenFolder = useCallback(async () => {
    try {
      const folder = await pickDcimFolder();
      if (folder) {
        await openCatalogFromPath(folder);
      }
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : String(err));
    }
  }, [openCatalogFromPath]);

  const handleTogglePlay = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.getState().playing) engine.pause();
    else engine.play();
  }, []);

  const handleSeek = useCallback((tSec: number) => {
    engineRef.current?.seek(tSec);
  }, []);

  const handleSeekBy = useCallback((deltaSec: number) => {
    const engine = engineRef.current;
    if (!engine) return;
    const st = engine.getState();
    engine.seek(Math.max(0, Math.min(st.tripDurationSec, st.currentTimeSec + deltaSec)));
  }, []);

  const handleSpeedChange = useCallback((rate: PlaybackSpeed) => {
    engineRef.current?.setSpeed(rate);
  }, []);

  const handleSwapChannels = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setSwapped(!engine.getState().swapped);
  }, []);

  const handleSelectDashboard = useCallback(() => {
    engineRef.current?.pause();
    setTripsDrawerOpen(false);
    setConfigureOpen(false);
    setShowDashboard(true);
  }, []);

  const handleLayoutChange = useCallback(
    (layout: LayoutMode) => {
      setShowDashboard(false);
      updateSettings({ layout });
    },
    [updateSettings],
  );

  const handleOpenTripFromDashboard = useCallback(
    (tripId: string) => {
      updateSettings({ layout: 'footage' });
      void selectTrip(tripId, undefined, { autoPlay: true, hideDashboard: true });
    },
    [selectTrip, updateSettings],
  );

  const handleReplayIncidentFromDashboard = useCallback(
    (incident: CatalogIncident) => {
      updateSettings({ layout: 'footage' });
      void selectTrip(incident.tripId, undefined, {
        seekSec: Math.max(0, incident.tSec - 3),
        autoPlay: true,
        hideDashboard: true,
      });
    },
    [selectTrip, updateSettings],
  );

  const handleCycleLayout = useCallback(() => {
    const current = normalizeLayout(settingsRef.current.layout);
    const nextIdx = (LAYOUT_ORDER.indexOf(current) + 1) % LAYOUT_ORDER.length;
    updateSettings({ layout: LAYOUT_ORDER[nextIdx] });
  }, [updateSettings]);

  const handleSetCameraMode = useCallback(
    (cameraMode: CameraMode) => {
      if (cameraMode !== 'overview') {
        prevCameraModeRef.current = cameraMode;
      }
      updateSettings({ cameraMode });
    },
    [updateSettings],
  );

  const handleLightingMoodChange = useCallback(
    (lightingMood: AppSettings['lightingMood']) => {
      updateSettings({ lightingMood });
    },
    [updateSettings],
  );

  const handleMapQualityChange = useCallback(
    (mapQuality: AppSettings['mapQuality']) => {
      updateSettings({ mapQuality });
    },
    [updateSettings],
  );

  const handleToggleOverview = useCallback(() => {
    const current = normalizeCameraMode(settingsRef.current.cameraMode);
    if (current === 'overview') {
      updateSettings({ cameraMode: prevCameraModeRef.current });
    } else {
      prevCameraModeRef.current = current;
      updateSettings({ cameraMode: 'overview' });
    }
  }, [updateSettings]);

  const tripIncidents = useMemo(
    () => buildTripIncidents(activeTripDetail, settings.bumpThresholdG),
    [activeTripDetail, settings.bumpThresholdG],
  );

  const handleJumpToIncident = useCallback((incident: TripIncident) => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.seek(Math.max(0, incident.tSec - 3));
    if (!engine.getState().playing) {
      engine.play();
    }
  }, []);

  const handleStepIncident = useCallback(
    (direction: 'prev' | 'next') => {
      const engine = engineRef.current;
      const t = engine ? engine.getState().currentTimeSec : playerState.currentTimeSec;
      const target = stepIncident(tripIncidents, t, direction, 3);
      if (target) {
        handleJumpToIncident(target);
      }
    },
    [tripIncidents, playerState.currentTimeSec, handleJumpToIncident],
  );

  const handleOpenIncidentsTab = useCallback(() => {
    setDrawerTab('incidents');
    setTripsDrawerOpen(true);
  }, []);

  const handleToggleExportMode = useCallback(() => {
    if (exportRange) {
      if (!exporting) setExportRange(null);
      return;
    }
    if (!activeTripDetail) return;
    const t = engineRef.current?.getState().currentTimeSec ?? playerState.currentTimeSec;
    const hasRear = activeTripDetail.clips.some((c) => Boolean(c.rearRelPath));
    if (!hasRear) setExportChannel('front');
    setExportStatus(null);
    setExportRange(clampExportRange(t, 10, 20, activeTripDetail.summary.durationSec));
  }, [exportRange, exporting, activeTripDetail, playerState.currentTimeSec]);

  const handleMarkIn = useCallback(() => {
    if (!activeTripDetail) return;
    const dur = activeTripDetail.summary.durationSec;
    const t = engineRef.current?.getState().currentTimeSec ?? playerState.currentTimeSec;
    setExportStatus(null);
    setExportRange((prev) => {
      if (!prev) {
        return clampExportRange(t, 0, 30, dur);
      }
      return setExportRangeStart(prev, t, dur);
    });
  }, [activeTripDetail, playerState.currentTimeSec]);

  const handleMarkOut = useCallback(() => {
    if (!activeTripDetail || !exportRange) return;
    const dur = activeTripDetail.summary.durationSec;
    const t = engineRef.current?.getState().currentTimeSec ?? playerState.currentTimeSec;
    setExportStatus(null);
    setExportRange((prev) => (prev ? setExportRangeEnd(prev, t, dur) : prev));
  }, [activeTripDetail, exportRange, playerState.currentTimeSec]);

  const handleRunExportMp4 = useCallback(async () => {
    if (!activeTripDetail || !exportRange || exporting) return;
    setExportStatus(null);
    const trip = activeTripDetail.summary;
    const defaultName = buildDefaultExportFilename(
      trip.index,
      trip.startLocalIso,
      exportRange.startSec,
      'mp4',
    );
    const outputPath = await pickExportPath(defaultName, 'mp4');
    if (!outputPath) return;

    setExporting(true);
    try {
      const res = await tauriClient.exportClipRange({
        tripId: trip.id,
        startSec: exportRange.startSec,
        endSec: exportRange.endSec,
        outputPath,
        channel: exportChannel,
      });
      const mb = (res.bytesWritten / (1024 * 1024)).toFixed(1);
      setExportStatus({
        kind: 'ok',
        text: `Saved ${res.durationSec.toFixed(1)}s MP4 (${mb} MB) to ${res.outputPath}`,
      });
    } catch (err) {
      setExportStatus({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setExporting(false);
    }
  }, [activeTripDetail, exportRange, exporting, exportChannel]);

  const handleRunExportGpx = useCallback(async () => {
    if (!activeTripDetail || exporting) return;
    setExportStatus(null);
    const trip = activeTripDetail.summary;
    const defaultName = buildDefaultExportFilename(trip.index, trip.startLocalIso, 0, 'gpx');
    const outputPath = await pickExportPath(defaultName, 'gpx');
    if (!outputPath) return;

    setExporting(true);
    try {
      const res = await tauriClient.exportTripGpx(trip.id, outputPath);
      setExportStatus({
        kind: 'ok',
        text: `Saved ${res.pointCount} GPS points to ${res.outputPath}`,
      });
    } catch (err) {
      setExportStatus({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setExporting(false);
    }
  }, [activeTripDetail, exporting]);

  const handleExportIncidentFromDashboard = useCallback(
    async (incident: CatalogIncident) => {
      const trip = catalog?.trips.find((t) => t.id === incident.tripId);
      if (!trip) return;
      engineRef.current?.pause();
      updateSettings({ layout: 'footage' });
      const range = clampExportRange(incident.tSec, 10, 20, trip.durationSec);
      await selectTrip(incident.tripId, undefined, {
        seekSec: Math.max(0, incident.tSec - 3),
        autoPlay: false,
        hideDashboard: true,
        exportRange: range,
      });
    },
    [catalog, selectTrip, updateSettings],
  );

  const handleEscape = useCallback(() => {
    if (bookmarkComposerOpen) {
      setBookmarkComposerOpen(false);
    } else if (configureOpen) {
      setConfigureOpen(false);
    } else if (tripsDrawerOpen) {
      setTripsDrawerOpen(false);
    } else if (exportRange && !exporting) {
      setExportRange(null);
    } else if (exportStatus) {
      setExportStatus(null);
    }
  }, [bookmarkComposerOpen, configureOpen, tripsDrawerOpen, exportRange, exporting, exportStatus]);

  const handleSaveTripMeta = useCallback(
    async (tripKey: string, name: string, note: string) => {
      try {
        const next = await tauriClient.saveTripMetadata(tripKey, name, note);
        setLibrary(next);
      } catch (err) {
        setArchiveNotice({
          kind: 'err',
          text: `Failed to save trip notes: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },
    [],
  );

  const handleAddBookmark = useCallback(
    async (label: string) => {
      const tripKey = activeTripDetail?.summary.startLocalIso;
      if (!tripKey) return;
      const tSec = engineRef.current?.getState().currentTimeSec ?? playerState.currentTimeSec;
      try {
        const next = await tauriClient.addTripBookmark(tripKey, tSec, label);
        setLibrary(next);
      } catch (err) {
        console.warn('Failed to save bookmark:', err);
      }
    },
    [activeTripDetail, playerState.currentTimeSec],
  );

  const handleJumpToBookmark = useCallback((bm: TripBookmark) => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.seek(bm.tSec);
    if (!engine.getState().playing) {
      engine.play();
    }
  }, []);

  const handleDeleteBookmark = useCallback(async (bookmarkId: string) => {
    try {
      const next = await tauriClient.deleteTripBookmark(bookmarkId);
      setLibrary(next);
    } catch (err) {
      console.warn('Failed to delete bookmark:', err);
    }
  }, []);

  const handleArchiveTrip = useCallback(async (trip: TripSummary) => {
    try {
      const destDir = await pickArchiveFolder();
      if (!destDir) return;
      setArchivingTripId(trip.id);
      setArchiveNotice(null);
      const res = await tauriClient.archiveTripToFolder(trip.id, destDir);
      setArchiveNotice({
        kind: 'ok',
        text: `Archived ${res.filesCopied} files (${formatBytes(res.bytesCopied)}) to ${res.archiveDir}`,
      });
    } catch (err) {
      setArchiveNotice({
        kind: 'err',
        text: `Archive failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setArchivingTripId(null);
    }
  }, []);

  useKeyboardShortcuts({
    onTogglePlay: handleTogglePlay,
    onSeekBy: handleSeekBy,
    onSwapChannels: handleSwapChannels,
    onCycleLayout: handleCycleLayout,
    onToggleOverview: handleToggleOverview,
    onSetCameraMode: handleSetCameraMode,
    onPrevIncident: () => handleStepIncident('prev'),
    onNextIncident: () => handleStepIncident('next'),
    onAddBookmark: () => {
      if (activeTripDetail) {
        engineRef.current?.pause();
        setBookmarkComposerOpen(true);
      }
    },
    onMarkIn: handleMarkIn,
    onMarkOut: handleMarkOut,
    exportRangeActive: exportRange !== null,
    dialogOpen: tripsDrawerOpen || configureOpen,
    onEscape: handleEscape,
    enabled: settingsLoaded && !showDashboard && !bookmarkComposerOpen,
  });

  // Memoized OSM cell fetcher with client-side memory cache & in-flight deduplication
  const requestOsmCell = useCallback(async (cellX: number, cellY: number): Promise<OsmCellData> => {
    const key = `${cellX},${cellY}`;
    const cached = osmMemoryCacheRef.current.get(key);
    if (cached && !cached.offlineFallback) {
      return cached;
    }
    const inflight = osmInflightRef.current.get(key);
    if (inflight) return inflight;

    const promise = tauriClient
      .getOsmCell(cellX, cellY)
      .then((data) => {
        if (!data.offlineFallback) {
          osmMemoryCacheRef.current.set(key, data);
        }
        return data;
      })
      .finally(() => {
        osmInflightRef.current.delete(key);
      });

    osmInflightRef.current.set(key, promise);
    return promise;
  }, []);

  // Draggable split divider (40%–82%)
  const handleDividerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingSplit(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleDividerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingSplit || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((e.clientX - rect.left) / rect.width) * 100;
    const clamped = Math.max(40, Math.min(82, Math.round(pct)));
    updateSettings({ splitPct: clamped });
  };

  const handleDividerPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingSplit) return;
    setIsDraggingSplit(false);
    e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const layout = normalizeLayout(settings.layout);
  const pipPos = normalizePipPos(settings.pipPos);
  const activeTrip = activeTripDetail?.summary ?? null;
  const activeTripName = activeTrip ? getTripDisplayName(activeTrip, library) : null;
  const activeTripBookmarks = useMemo(
    () => getTripBookmarks(activeTrip?.startLocalIso ?? null, library),
    [activeTrip?.startLocalIso, library],
  );

  const telemetryHud = useMemo(
    () => sampleTelemetryHud(activeTripDetail, playerState.currentTimeSec),
    [activeTripDetail, playerState.currentTimeSec],
  );

  // Position styles keep VideoStage and OvercookedViewport ALWAYS mounted in the same tree slot.
  const videoPaneStyle: React.CSSProperties =
    layout === 'footage'
      ? {
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: 0,
          width: `calc(${settings.splitPct}% - 4px)`,
          borderRadius: 14,
          overflow: 'hidden',
          zIndex: 10,
        }
      : layout === 'cinema'
        ? {
            position: 'absolute',
            inset: 0,
            borderRadius: 14,
            overflow: 'hidden',
            zIndex: 10,
          }
        : {
            position: 'absolute',
            left: 12,
            bottom: 12,
            width: '28%',
            minWidth: 240,
            maxWidth: 400,
            aspectRatio: '16 / 9',
            borderRadius: 14,
            overflow: 'hidden',
            zIndex: 25,
            border: '1px solid rgba(255, 255, 255, 0.16)',
            boxShadow: '0 20px 45px rgba(0, 0, 0, 0.6)',
          };

  const mapPaneStyle: React.CSSProperties =
    layout === 'footage'
      ? {
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: `calc(${settings.splitPct}% + 4px)`,
          right: 0,
          borderRadius: 14,
          overflow: 'hidden',
          zIndex: 10,
        }
      : layout === 'cinema'
        ? {
            position: 'absolute',
            right: 12,
            bottom: 12,
            width: '28%',
            minWidth: 240,
            maxWidth: 400,
            aspectRatio: '16 / 10',
            borderRadius: 14,
            overflow: 'hidden',
            zIndex: 25,
            border: '1px solid rgba(255, 255, 255, 0.16)',
            boxShadow: '0 20px 45px rgba(0, 0, 0, 0.6)',
          }
        : {
            position: 'absolute',
            inset: 0,
            borderRadius: 14,
            overflow: 'hidden',
            zIndex: 10,
          };

  const showEmptyOverlay = !loadingCatalog && !catalog;
  const dashboardVisible = showDashboard && Boolean(catalog) && !loadingCatalog;
  const hotplugActive = shouldPollHotplug({
    bootDone,
    loadingCatalog,
    hasCatalog: Boolean(catalog),
    mediaDisconnected: playerState.mediaDisconnected,
  });

  useEffect(() => {
    if (!hotplugActive) return;
    let stopped = false;
    let inFlight = false;
    const timerId = window.setInterval(() => {
      if (stopped || inFlight) return;
      inFlight = true;
      tauriClient
        .detectDcimDrives()
        .then((drives) => {
          if (stopped) return;
          const target = pickHotplugDrive(
            drives,
            catalog?.dcimRoot ?? settingsRef.current.lastDcimRoot,
          );
          if (target) {
            stopped = true;
            window.clearInterval(timerId);
            void openCatalogFromPath(target);
          }
        })
        .catch((err) => {
          console.warn('Hot-plug drive poll failed:', err);
        })
        .finally(() => {
          inFlight = false;
        });
    }, 2500);
    return () => {
      stopped = true;
      window.clearInterval(timerId);
    };
  }, [hotplugActive, catalog?.dcimRoot, openCatalogFromPath]);

  return (
    <div className="flex h-screen w-screen flex-col gap-2 overflow-hidden bg-[#07080a] p-2 text-zinc-100">
      <HeaderBar
        activeTrip={activeTrip}
        activeTripName={activeTripName}
        tripCount={catalog?.trips.length ?? 0}
        dcimRoot={catalog?.dcimRoot ?? null}
        layout={layout}
        showDashboard={dashboardVisible}
        tripsDrawerOpen={tripsDrawerOpen}
        configureOpen={configureOpen}
        onToggleTripsDrawer={() => setTripsDrawerOpen((o) => !o)}
        onOpenFolder={handleOpenFolder}
        onSelectDashboard={handleSelectDashboard}
        onLayoutChange={handleLayoutChange}
        onToggleConfigure={() => setConfigureOpen((o) => !o)}
        updateVersion={
          updater.status === 'available' || updater.status === 'downloading'
            ? updater.availableVersion
            : null
        }
        updateDownloadingPct={updater.status === 'downloading' ? updater.progressPct : null}
        onInstallUpdate={() => {
          void updater.installUpdate();
        }}
      />

      {/* Main workspace: both VideoStage and OvercookedViewport stay mounted across all layouts */}
      <main
        ref={stageRef}
        className={`relative min-h-0 flex-1 overflow-hidden ${
          isDraggingSplit ? 'cursor-col-resize select-none' : ''
        }`}
      >
        {/* VideoStage container */}
        <div style={videoPaneStyle} className="cockpit-surface bg-black">
          <VideoStage
            playerState={playerState}
            pipPos={layout === 'map' ? 'off' : pipPos}
            telemetry={telemetryHud}
            onVideoSlotsReady={handleVideoSlotsReady}
            onSwapChannels={handleSwapChannels}
            onOpenFolder={handleOpenFolder}
            onTogglePlay={handleTogglePlay}
          />
        </div>

        {/* Draggable split divider (only in Footage-First split mode) */}
        {layout === 'footage' && (
          <div
            onPointerDown={handleDividerPointerDown}
            onPointerMove={handleDividerPointerMove}
            onPointerUp={handleDividerPointerUp}
            onPointerCancel={handleDividerPointerUp}
            onKeyDown={(e) => {
              const step = e.shiftKey ? 10 : 2;
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                updateSettings({ splitPct: settings.splitPct - step });
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                updateSettings({ splitPct: settings.splitPct + step });
              } else if (e.key === 'Home') {
                e.preventDefault();
                updateSettings({ splitPct: 40 });
              } else if (e.key === 'End') {
                e.preventDefault();
                updateSettings({ splitPct: 82 });
              }
            }}
            style={{ left: `${settings.splitPct}%` }}
            title="Drag to resize split (40%–82%)"
            role="separator"
            tabIndex={0}
            aria-label="Resize video and map split"
            aria-orientation="vertical"
            aria-valuemin={40}
            aria-valuemax={82}
            aria-valuenow={settings.splitPct}
            className="group absolute bottom-0 top-0 z-30 flex w-3 -translate-x-1/2 cursor-col-resize items-center justify-center touch-none"
          >
            <div
              className={`h-10 w-1 rounded-full transition-colors ${
                isDraggingSplit
                  ? 'bg-amber-400'
                  : 'bg-white/15 group-hover:bg-amber-400 group-focus-visible:bg-amber-400'
              }`}
            />
          </div>
        )}

        {/* 3D Overcooked Diorama container */}
        <div style={mapPaneStyle} className="cockpit-surface bg-zinc-900">
          <OvercookedViewport
            tripDetail={activeTripDetail}
            allTrips={catalog?.trips ?? []}
            currentTimeSec={playerState.currentTimeSec}
            playbackSpeed={playerState.speed}
            settings={settings}
            mediaBaseUrl={catalog?.mediaBaseUrl ?? ''}
            mediaToken={catalog?.mediaToken ?? ''}
            requestOsmCell={requestOsmCell}
            onSeek={handleSeek}
            onSelectTrip={(id) => {
              void selectTrip(id);
            }}
            onCameraModeChange={handleSetCameraMode}
            onLightingMoodChange={handleLightingMoodChange}
            onMapQualityChange={handleMapQualityChange}
          />
        </div>

        {/* Dashboard overlay (keeps VideoStage & OvercookedViewport mounted underneath) */}
        {dashboardVisible && catalog && (
          <DashboardView
            catalog={catalog}
            library={library}
            activeTripId={activeTrip?.id ?? null}
            bumpThresholdG={settings.bumpThresholdG}
            archivingTripId={archivingTripId}
            archiveNotice={archiveNotice}
            onDismissArchiveNotice={() => setArchiveNotice(null)}
            onSaveTripMeta={handleSaveTripMeta}
            onArchiveTrip={(trip) => {
              void handleArchiveTrip(trip);
            }}
            onOpenTrip={handleOpenTripFromDashboard}
            onReplayIncident={handleReplayIncidentFromDashboard}
            onExportIncident={(inc) => {
              void handleExportIncidentFromDashboard(inc);
            }}
            onOpenFolder={() => {
              void handleOpenFolder();
            }}
            onCloseDashboard={() => setShowDashboard(false)}
          />
        )}

        {/* Loading overlay (hidden while initial boot splash is covering screen) */}
        {loadingCatalog && !splashVisible && (
          <div
            role="status"
            aria-live="polite"
            className="absolute inset-0 z-40 flex items-center justify-center bg-zinc-950/75 backdrop-blur-sm"
          >
            <div className="cockpit-surface flex flex-col items-center gap-3 px-6 py-5 shadow-2xl">
              <div className="h-7 w-7 animate-spin rounded-full border-2 border-zinc-700 border-t-amber-400 motion-reduce:animate-none" />
              <p className="text-sm font-medium text-zinc-200">
                Indexing DDPAI SD card…
              </p>
              <p className="text-xs text-zinc-400">
                Zero-copy scan of MP4 headers, GPS/tar telemetry & photos
              </p>
            </div>
          </div>
        )}

        {/* Empty / disconnected initial state */}
        {showEmptyOverlay && (
          <div className="absolute inset-0 z-40 flex items-center justify-center bg-zinc-950/85 backdrop-blur-sm">
            <div className="cockpit-surface max-w-md rounded-2xl p-7 text-center shadow-2xl">
              <img
                src={appIconUrl}
                alt="DriveWay"
                className="mx-auto mb-3 h-14 w-14 rounded-2xl shadow"
              />
              <h1 className="text-base font-semibold text-zinc-100">
                Insert DDPAI SD card or pick DCIM folder
              </h1>
              <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                DriveWay streams front & rear dashcam clips zero-copy directly
                from your SD card alongside an interactive 3D diorama map.
              </p>
              {catalogError && (
                <p
                  role="alert"
                  className="mt-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300"
                >
                  {catalogError}
                </p>
              )}
              <div className="mt-5 flex items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleOpenFolder()}
                  className="rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 shadow transition hover:bg-amber-300"
                >
                  Open Folder
                </button>
                <button
                  type="button"
                  onClick={() => void autoDetectAndLoad(settings)}
                  className="rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-2 text-xs font-medium text-zinc-200 transition hover:border-zinc-500 hover:bg-zinc-700"
                >
                  Retry Detect
                </button>
              </div>
              {hotplugActive && (
                <div className="mt-4 flex items-center justify-center gap-2 text-[11px] text-zinc-400">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                  <span>Listening for DDPAI SD card…</span>
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {!dashboardVisible && (
        <TimelineBar
          tripStartLocalIso={activeTrip?.startLocalIso ?? null}
          clips={activeTripDetail?.clips ?? []}
          incidents={tripIncidents}
          gpsSamples={activeTripDetail?.gpsSamples ?? []}
          gsensorSamples={activeTripDetail?.gsensorSamples ?? []}
          bumpThresholdG={settings.bumpThresholdG}
          currentTimeSec={playerState.currentTimeSec}
          durationSec={playerState.tripDurationSec}
          playing={playerState.playing}
          speed={playerState.speed}
          activeClipIndex={playerState.activeClipIndex}
          mediaBaseUrl={catalog?.mediaBaseUrl ?? ''}
          mediaToken={catalog?.mediaToken ?? ''}
          onTogglePlay={handleTogglePlay}
          onSeek={handleSeek}
          onSpeedChange={handleSpeedChange}
          onJumpToIncident={handleJumpToIncident}
          onStepIncident={handleStepIncident}
          onOpenIncidentsTab={handleOpenIncidentsTab}
          exportRange={exportRange}
          hasRearClips={Boolean(activeTripDetail?.clips.some((c) => Boolean(c.rearRelPath)))}
          hasGps={Boolean(activeTrip?.hasGps)}
          exportChannel={exportChannel}
          exporting={exporting}
          exportStatus={exportStatus}
          onToggleExportMode={handleToggleExportMode}
          onExportRangeChange={(next) => {
            setExportStatus(null);
            setExportRange(next);
          }}
          onExportChannelChange={setExportChannel}
          onMarkIn={handleMarkIn}
          onMarkOut={handleMarkOut}
          onRunExportMp4={() => {
            void handleRunExportMp4();
          }}
          onRunExportGpx={() => {
            void handleRunExportGpx();
          }}
          onCloseExport={() => {
            if (!exporting) setExportRange(null);
          }}
          onDismissExportStatus={() => setExportStatus(null)}
          bookmarks={activeTripBookmarks}
          onAddBookmark={(label) => {
            void handleAddBookmark(label);
          }}
          onJumpToBookmark={handleJumpToBookmark}
          bookmarkComposerOpen={bookmarkComposerOpen}
          onBookmarkComposerOpenChange={setBookmarkComposerOpen}
        />
      )}

      <TripsDrawer
        open={tripsDrawerOpen}
        activeTab={drawerTab}
        onTabChange={setDrawerTab}
        trips={catalog?.trips ?? []}
        library={library}
        activeTripId={activeTrip?.id ?? null}
        activeTripStartLocalIso={activeTrip?.startLocalIso ?? null}
        activeTripIncidents={tripIncidents}
        activeTripBookmarks={activeTripBookmarks}
        currentTimeSec={playerState.currentTimeSec}
        mediaBaseUrl={catalog?.mediaBaseUrl ?? ''}
        mediaToken={catalog?.mediaToken ?? ''}
        onSelectTrip={(id) => {
          void selectTrip(id, undefined, { hideDashboard: true });
        }}
        onJumpToIncident={(inc) => {
          setShowDashboard(false);
          handleJumpToIncident(inc);
        }}
        onJumpToBookmark={(bm) => {
          setShowDashboard(false);
          handleJumpToBookmark(bm);
          setTripsDrawerOpen(false);
        }}
        onDeleteBookmark={(id) => {
          void handleDeleteBookmark(id);
        }}
        onClose={() => setTripsDrawerOpen(false)}
      />

      <ConfigurePopover
        open={configureOpen}
        settings={settings}
        onChange={updateSettings}
        onClose={() => setConfigureOpen(false)}
        updater={updater}
      />
      <SplashScreen
        visible={splashVisible}
        fadingOut={splashFading}
        statusText={getSplashStatusText(settingsLoaded, loadingCatalog)}
        appVersion={updater.currentVersion}
      />
    </div>
  );
}
