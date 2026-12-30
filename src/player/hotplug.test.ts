import { describe, expect, it } from 'vitest';
import { pickHotplugDrive, shouldPollHotplug } from './hotplug';

describe('shouldPollHotplug', () => {
  it('stays off before boot finishes', () => {
    expect(
      shouldPollHotplug({
        bootDone: false,
        loadingCatalog: false,
        hasCatalog: false,
        mediaDisconnected: false,
      }),
    ).toBe(false);
  });

  it('stays off while catalog is loading', () => {
    expect(
      shouldPollHotplug({
        bootDone: true,
        loadingCatalog: true,
        hasCatalog: false,
        mediaDisconnected: false,
      }),
    ).toBe(false);
  });

  it('polls when no catalog is loaded', () => {
    expect(
      shouldPollHotplug({
        bootDone: true,
        loadingCatalog: false,
        hasCatalog: false,
        mediaDisconnected: false,
      }),
    ).toBe(true);
  });

  it('stays off during normal playback with a loaded catalog', () => {
    expect(
      shouldPollHotplug({
        bootDone: true,
        loadingCatalog: false,
        hasCatalog: true,
        mediaDisconnected: false,
      }),
    ).toBe(false);
  });

  it('polls to recover when media is disconnected', () => {
    expect(
      shouldPollHotplug({
        bootDone: true,
        loadingCatalog: false,
        hasCatalog: true,
        mediaDisconnected: true,
      }),
    ).toBe(true);
  });
});

describe('pickHotplugDrive', () => {
  it('returns null when no drives are present', () => {
    expect(pickHotplugDrive([], 'D:\\DCIM')).toBeNull();
  });

  it('prefers case-insensitive trimmed match for preferredRoot', () => {
    expect(
      pickHotplugDrive(['D:\\DCIM', 'E:\\DCIM'], '  e:\\dcim  '),
    ).toBe('E:\\DCIM');
  });

  it('falls back to first drive when preferredRoot is null or absent', () => {
    expect(pickHotplugDrive(['D:\\DCIM', 'E:\\DCIM'], null)).toBe('D:\\DCIM');
    expect(pickHotplugDrive(['F:\\DCIM', 'G:\\DCIM'], 'D:\\DCIM')).toBe('F:\\DCIM');
  });
});
