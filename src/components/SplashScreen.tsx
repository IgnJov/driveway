import React from 'react';
import appIconUrl from '../assets/app-icon.png';

export interface SplashScreenProps {
  visible: boolean;
  fadingOut: boolean;
  statusText: string;
  appVersion?: string;
}

export function getSplashStatusText(
  settingsLoaded: boolean,
  loadingCatalog: boolean,
): string {
  if (!settingsLoaded) return 'Loading cockpit preferences…';
  if (loadingCatalog) return 'Scanning DDPAI SD card & telemetry…';
  return 'Launching cockpit…';
}

export const SplashScreen: React.FC<SplashScreenProps> = ({
  visible,
  fadingOut,
  statusText,
  appVersion = '0.1.4',
}) => {
  if (!visible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading DriveWay"
      className={`fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#07080a] transition-opacity duration-300 motion-reduce:transition-none ${
        fadingOut ? 'pointer-events-none opacity-0' : 'opacity-100'
      }`}
    >
      <div className="relative flex flex-col items-center">
        {/* Emblem */}
        <img
          src={appIconUrl}
          alt="DriveWay"
          className="mb-5 h-20 w-20 rounded-2xl shadow-[0_12px_32px_rgba(0,0,0,0.55)]"
        />

        {/* Brand wordmark */}
        <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
          DriveWay
        </h1>
        <p className="mt-1.5 text-[11px] font-medium tracking-wide text-zinc-400">
          Zero-Copy Dashcam Cockpit
        </p>

        {/* Progress track */}
        <div className="mt-7 h-1 w-56 overflow-hidden rounded-full bg-white/10">
          <div
            className={`h-full rounded-full bg-gradient-to-r from-amber-500 via-amber-300 to-orange-500 ${
              fadingOut
                ? 'w-full transition-all duration-200 motion-reduce:transition-none'
                : 'splash-progress-bar w-1/3'
            }`}
          />
        </div>

        {/* Live boot status */}
        <p className="mt-3 text-xs text-zinc-400 tabular-nums">{statusText}</p>
      </div>

      {/* Subtle footer version label */}
      <p className="absolute bottom-6 text-[11px] tracking-wide text-zinc-400">
        v{appVersion} · Direct SD Card Stream
      </p>
    </div>
  );
};
