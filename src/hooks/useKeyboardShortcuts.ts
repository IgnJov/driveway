import { useEffect, useRef } from 'react';

export type LayoutMode = 'footage' | 'cinema' | 'map';
export type CameraMode = 'isometric' | 'arcade' | 'overview';

export interface KeyboardShortcutHandlers {
  onTogglePlay: () => void;
  onSeekBy: (deltaSec: number) => void;
  onSwapChannels: () => void;
  onCycleLayout: () => void;
  onToggleOverview: () => void;
  onSetCameraMode: (mode: CameraMode) => void;
  onPrevIncident?: () => void;
  onNextIncident?: () => void;
  onAddBookmark?: () => void;
  onMarkIn?: () => void;
  onMarkOut?: () => void;
  exportRangeActive?: boolean;
  dialogOpen?: boolean;
  onEscape?: () => void;
  enabled?: boolean;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

function isInteractiveControl(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(
    target.closest(
      'button, a, [role="button"], [role="tab"], [role="switch"], [role="slider"], [role="radio"]',
    ),
  );
}

export function useKeyboardShortcuts(handlers: KeyboardShortcutHandlers): void {
  const enabled = handlers.enabled ?? true;
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    if (!enabled) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const h = handlersRef.current;
      if (isEditableTarget(e.target)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.code === 'Escape') {
        if (h.onEscape) {
          e.preventDefault();
          h.onEscape();
        }
        return;
      }

      if (h.dialogOpen) return;

      if (e.repeat && e.code !== 'ArrowLeft' && e.code !== 'ArrowRight') {
        return;
      }

      switch (e.code) {
        case 'Space':
          if (isInteractiveControl(e.target)) return;
          e.preventDefault();
          h.onTogglePlay();
          return;
        case 'ArrowLeft':
          e.preventDefault();
          h.onSeekBy(e.shiftKey ? -30 : -5);
          return;
        case 'ArrowRight':
          e.preventDefault();
          h.onSeekBy(e.shiftKey ? 30 : 5);
          return;
        case 'Digit1':
          e.preventDefault();
          h.onSetCameraMode('isometric');
          return;
        case 'Digit2':
          e.preventDefault();
          h.onSetCameraMode('arcade');
          return;
        case 'Digit3':
          e.preventDefault();
          h.onSetCameraMode('overview');
          return;
        case 'BracketLeft':
          if (h.onPrevIncident) {
            e.preventDefault();
            h.onPrevIncident();
          }
          return;
        case 'BracketRight':
          if (h.onNextIncident) {
            e.preventDefault();
            h.onNextIncident();
          }
          return;
        default:
          break;
      }

      switch (e.key.toLowerCase()) {
        case 's':
          e.preventDefault();
          h.onSwapChannels();
          break;
        case 'm':
          e.preventDefault();
          h.onCycleLayout();
          break;
        case 'v':
          e.preventDefault();
          h.onToggleOverview();
          break;
        case 'i':
          if (h.onMarkIn) {
            e.preventDefault();
            h.onMarkIn();
          }
          break;
        case 'o':
          if (h.exportRangeActive && h.onMarkOut) {
            e.preventDefault();
            h.onMarkOut();
          } else {
            e.preventDefault();
            h.onToggleOverview();
          }
          break;
        case 'b':
          if (h.onAddBookmark) {
            e.preventDefault();
            h.onAddBookmark();
          }
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);
}
