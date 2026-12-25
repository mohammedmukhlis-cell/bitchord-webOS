import { getPlayhead, usePlayer } from '@/state/player';
import { useUi } from '@/state/ui';

declare global {
  interface Window {
    webOSSystem?: unknown;
  }
}

export function detectWebOS(): boolean {
  return typeof window !== 'undefined' && 'webOSSystem' in window;
}

export const isWebOS = detectWebOS();

const FOCUSABLE =
  'button:not([disabled]):not([aria-hidden="true"]),a[href]:not([aria-hidden="true"]),input:not([disabled]):not([aria-hidden="true"]),textarea:not([disabled]):not([aria-hidden="true"]),select:not([disabled]):not([aria-hidden="true"]),[tabindex="0"]:not([aria-hidden="true"]),[data-scrubber]';

function isInteractable(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = getComputedStyle(element);
  if (style.visibility === 'hidden' || style.display === 'none') return false;
  if (style.pointerEvents === 'none') return false;
  if (style.opacity !== '' && Number(style.opacity) === 0) return false;
  if (element.closest('[aria-hidden="true"], [inert]')) return false;
  return true;
}

export function topWebOSOverlay(): HTMLElement | null {
  const menus = document.querySelectorAll<HTMLElement>('[role="menu"]');
  if (menus.length) return menus[menus.length - 1]!;
  const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')].filter(
    (element) => !element.hasAttribute('data-full-screen'),
  );
  if (dialogs.length) return dialogs[dialogs.length - 1]!;
  const fullScreen = document.querySelector<HTMLElement>('[data-full-screen]');
  if (fullScreen) return fullScreen;
  const sidePanel = document.querySelector<HTMLElement>('aside[aria-label="Up Next"], aside[aria-label="Lyrics"]');
  return sidePanel;
}

export function closeTopWebOSOverlay(): boolean {
  const overlay = topWebOSOverlay();
  if (!overlay) return false;
  if (overlay.getAttribute('role') === 'menu' || (overlay.matches('[role="dialog"], [role="alertdialog"]') && !overlay.hasAttribute('data-full-screen'))) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    return true;
  }
  if (overlay.hasAttribute('data-full-screen')) {
    useUi.getState().setFullScreen(false);
    return true;
  }
  if (overlay.matches('aside[aria-label="Up Next"], aside[aria-label="Lyrics"]')) {
    useUi.getState().closeSidePanel();
    return true;
  }
  return false;
}

function focusCandidates(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(isInteractable);
}

function seekBy(delta: number) {
  const head = getPlayhead();
  if (!head) return;
  usePlayer.getState().seek(Math.max(0, head.sec + delta));
}

export function initWebOSRemote(handlers: {
  onBack: () => void;
  onPlay?: () => void;
  onPause?: () => void;
  onPlayPause?: () => void;
  onNext?: () => void;
  onPrev?: () => void;
  onStop?: () => void;
  onSeekBy?: (delta: number) => void;
}): () => void {
  if (!detectWebOS()) return () => {};

  const onKeyDown = (event: KeyboardEvent) => {
    switch (event.keyCode) {
      case 461:
        event.preventDefault();
        if (!closeTopWebOSOverlay()) handlers.onBack();
        break;
      case 415:
        event.preventDefault();
        if (handlers.onPlay) handlers.onPlay();
        else handlers.onPlayPause?.();
        break;
      case 19:
        event.preventDefault();
        if (handlers.onPause) handlers.onPause();
        else handlers.onPlayPause?.();
        break;
      case 417:
        event.preventDefault();
        (handlers.onSeekBy ?? seekBy)(10);
        break;
      case 412:
        event.preventDefault();
        (handlers.onSeekBy ?? seekBy)(-10);
        break;
      case 413:
        event.preventDefault();
        handlers.onStop?.();
        break;
    }

    if (event.defaultPrevented) return;
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(event.key)) return;
    if (event.key === 'Enter') {
      const focused = document.activeElement;
      if (focused instanceof HTMLInputElement && (focused.type === 'checkbox' || focused.type === 'radio')) {
        event.preventDefault();
        focused.click();
      }
      return;
    }

    const current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (current instanceof HTMLSelectElement && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) return;
    if (current instanceof HTMLInputElement && current.type === 'range' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      return;
    }
    if (current instanceof HTMLInputElement && ['text', 'url', 'password', 'search', 'email'].includes(current.type) && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      const start = current.selectionStart ?? 0;
      const end = current.selectionEnd ?? 0;
      if (event.key === 'ArrowLeft' && start > 0) return;
      if (event.key === 'ArrowRight' && end < current.value.length) return;
    }
    if (current instanceof HTMLTextAreaElement && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      const atStart = (current.selectionStart ?? 0) === 0;
      const atEnd = (current.selectionEnd ?? 0) === current.value.length;
      if (event.key === 'ArrowUp' && !atStart) return;
      if (event.key === 'ArrowDown' && !atEnd) return;
    }
    if (current?.closest('[data-scrubber]') && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      seekBy(event.key === 'ArrowRight' ? 5 : -5);
      return;
    }

    event.preventDefault();
    const overlay = topWebOSOverlay();
    const candidates = focusCandidates(overlay ?? document);
    if (!candidates.length) return;
    if (!current || current === document.body || !candidates.includes(current) || (overlay && !overlay.contains(current))) {
      candidates[0]?.focus();
      candidates[0]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return;
    }

    const from = current.getBoundingClientRect();
    const center = (rect: DOMRect) => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
    const origin = center(from);
    const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    const ranked = candidates
      .filter((element) => element !== current)
      .map((element) => {
        const rect = element.getBoundingClientRect();
        const point = center(rect);
        const horizontal = point.x - origin.x;
        const vertical = point.y - origin.y;
        const forward = dx ? horizontal * dx > 0 : vertical * dy > 0;
        const distance = Math.hypot(horizontal, vertical);
        const cross = dx ? Math.abs(vertical) : Math.abs(horizontal);
        return forward ? { element, distance: distance + cross * 2 } : null;
      })
      .filter((item): item is { element: HTMLElement; distance: number } => item !== null)
      .sort((a, b) => a.distance - b.distance);
    const next = ranked[0]?.element;
    next?.focus();
    next?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
