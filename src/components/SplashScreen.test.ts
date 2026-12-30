import { describe, expect, it } from 'vitest';
import { getSplashStatusText } from './SplashScreen';

describe('getSplashStatusText', () => {
  it('shows preferences message before settings finish loading', () => {
    expect(getSplashStatusText(false, false)).toBe('Loading cockpit preferences…');
    expect(getSplashStatusText(false, true)).toBe('Loading cockpit preferences…');
  });

  it('shows scanning message while indexing the SD card', () => {
    expect(getSplashStatusText(true, true)).toBe('Scanning DDPAI SD card & telemetry…');
  });

  it('shows launching message once settings and catalog boot complete', () => {
    expect(getSplashStatusText(true, false)).toBe('Launching cockpit…');
  });
});
