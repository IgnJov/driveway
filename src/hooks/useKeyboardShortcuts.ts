import { useEffect } from 'react';

export type LayoutMode = 'footage' | 'cinema' | 'map';
export type CameraMode = 'isometric' | 'arcade' | 'overview';

export interface KeyboardShortcutHandlers {
  onTogglePlay: () => void;
  onSeekBy: (deltaSec: number) => void;
  onSwapChannels: () => void;
  onCycleLayout: () => void;
  onToggleOverview: () => void;
  onSetCameraMode: (mode: CameraMode) => void;
  enabled?: boolean;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

export function useKeyboardShortcuts(handlers: KeyboardShortcutHandlers): void {
  const {
    onTogglePlay,
    onSeekBy,
    onSwapChannels,
    onCycleLayout,
    onToggleOverview,
    onSetCameraMode,
    enabled = true,
  } = handlers;

  useEffect(() => {
    if (!enabled) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      switch (e.code) {
        case 'Space':
          e.preventDefault();
          onTogglePlay();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          onSeekBy(e.shiftKey ? -30 : -5);
          break;
        case 'ArrowRight':
          e.preventDefault();
          onSeekBy(e.shiftKey ? 30 : 5);
          break;
        case 'KeyS':
          e.preventDefault();
          onSwapChannels();
          break;
        case 'KeyM':
          e.preventDefault();
          onCycleLayout();
          break;
        case 'KeyO':
          e.preventDefault();
          onToggleOverview();
          break;
        case 'Digit1':
          e.preventDefault();
          onSetCameraMode('isometric');
          break;
        case 'Digit2':
          e.preventDefault();
          onSetCameraMode('arcade');
          break;
        case 'Digit3':
          e.preventDefault();
          onSetCameraMode('overview');
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    enabled,
    onTogglePlay,
    onSeekBy,
    onSwapChannels,
    onCycleLayout,
    onToggleOverview,
    onSetCameraMode,
  ]);
}
