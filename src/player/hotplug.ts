export interface HotplugPollState {
  bootDone: boolean;
  loadingCatalog: boolean;
  hasCatalog: boolean;
  mediaDisconnected: boolean;
}

export function shouldPollHotplug(state: HotplugPollState): boolean {
  return (
    state.bootDone &&
    !state.loadingCatalog &&
    (!state.hasCatalog || state.mediaDisconnected)
  );
}

export function pickHotplugDrive(
  drives: readonly string[],
  preferredRoot: string | null,
): string | null {
  if (drives.length === 0) return null;
  const preferred = preferredRoot?.trim().toLowerCase() ?? '';
  if (preferred.length > 0) {
    const match = drives.find((d) => d.trim().toLowerCase() === preferred);
    if (match) return match;
  }
  return drives[0];
}
