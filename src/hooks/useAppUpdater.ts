import { useCallback, useEffect, useRef, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'up-to-date'
  | 'error';

export interface AppUpdaterState {
  status: UpdaterStatus;
  currentVersion: string;
  availableVersion: string | null;
  progressPct: number | null;
  error: string | null;
  checkForUpdates: (manual?: boolean) => Promise<void>;
  installUpdate: () => Promise<void>;
}

const FALLBACK_VERSION = '0.1.6';
const STARTUP_CHECK_DELAY_MS = 4000;

export function computeDownloadPercent(
  downloaded: number,
  total: number | null,
): number | null {
  if (!Number.isFinite(downloaded) || total === null || !Number.isFinite(total) || total <= 0) {
    return null;
  }
  const safeDownloaded = Math.max(0, downloaded);
  return Math.min(100, Math.round((safeDownloaded / total) * 100));
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function useAppUpdater(): AppUpdaterState {
  const [status, setStatus] = useState<UpdaterStatus>('idle');
  const [currentVersion, setCurrentVersion] = useState<string>(FALLBACK_VERSION);
  const [availableVersion, setAvailableVersion] = useState<string | null>(null);
  const [progressPct, setProgressPct] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pendingUpdateRef = useRef<Update | null>(null);
  const busyRef = useRef(false);

  const checkForUpdates = useCallback(async (manual = false) => {
    if (!isTauriRuntime() || busyRef.current) return;
    busyRef.current = true;
    if (manual) {
      setStatus('checking');
      setError(null);
    }

    try {
      const update = await check();
      if (update) {
        pendingUpdateRef.current = update;
        setAvailableVersion(update.version);
        setError(null);
        setStatus('available');
      } else {
        pendingUpdateRef.current = null;
        setAvailableVersion(null);
        setStatus(manual ? 'up-to-date' : 'idle');
      }
    } catch (err) {
      if (manual) {
        const message = err instanceof Error ? err.message : String(err);
        setError(message || 'Could not check for updates');
        setStatus('error');
      } else {
        // Silent failure on background startup check (offline or no release yet)
        setStatus('idle');
      }
    } finally {
      busyRef.current = false;
    }
  }, []);

  const installUpdate = useCallback(async () => {
    const update = pendingUpdateRef.current;
    if (!isTauriRuntime() || !update || busyRef.current) return;
    busyRef.current = true;
    setStatus('downloading');
    setProgressPct(0);
    setError(null);

    let totalBytes: number | null = null;
    let downloadedBytes = 0;

    try {
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          totalBytes = event.data.contentLength ?? null;
          downloadedBytes = 0;
          setProgressPct(computeDownloadPercent(0, totalBytes));
        } else if (event.event === 'Progress') {
          downloadedBytes += event.data.chunkLength;
          setProgressPct(computeDownloadPercent(downloadedBytes, totalBytes));
        } else if (event.event === 'Finished') {
          setProgressPct(100);
          setStatus('ready');
        }
      });
      await relaunch();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message || 'Update installation failed');
      setStatus('error');
      busyRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    void getVersion()
      .then((ver) => {
        if (!cancelled && ver) setCurrentVersion(ver);
      })
      .catch(() => {
        // Keep fallback version string
      });

    const timer = window.setTimeout(() => {
      if (!cancelled) void checkForUpdates(false);
    }, STARTUP_CHECK_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [checkForUpdates]);

  return {
    status,
    currentVersion,
    availableVersion,
    progressPct,
    error,
    checkForUpdates,
    installUpdate,
  };
}
