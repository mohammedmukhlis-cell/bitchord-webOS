declare global {
  interface Window {
    webOSSystem?: unknown;
  }
}

export const isWebOS = typeof window !== 'undefined' && 'webOSSystem' in window;

export function initWebOSRemote(handlers: {
  onBack: () => void;
  onPlayPause?: () => void;
  onNext?: () => void;
  onPrev?: () => void;
  onStop?: () => void;
}): () => void {
  if (!isWebOS) return () => {};

  const onKeyDown = (event: KeyboardEvent) => {
    switch (event.keyCode) {
      case 461:
        event.preventDefault();
        handlers.onBack();
        break;
      case 415:
      case 19:
        event.preventDefault();
        handlers.onPlayPause?.();
        break;
      case 417:
        event.preventDefault();
        handlers.onNext?.();
        break;
      case 412:
        event.preventDefault();
        handlers.onPrev?.();
        break;
      case 413:
        event.preventDefault();
        handlers.onStop?.();
        break;
    }

    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(event.key)) return;
    if (event.key === 'Enter') return;

    event.preventDefault();
    const current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const candidates = Array.from(document.querySelectorAll<HTMLElement>(
      'button:not([disabled]):not([aria-hidden="true"]),a[href]:not([aria-hidden="true"]),input:not([disabled]):not([aria-hidden="true"]),select:not([disabled]):not([aria-hidden="true"]),[tabindex="0"]:not([aria-hidden="true"])',
    )).filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== 'hidden';
    });
    if (!candidates.length) return;
    if (!current) {
      candidates[0]?.focus();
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
        const forward = dx ? (horizontal * dx > 0) : (vertical * dy > 0);
        const distance = Math.hypot(horizontal, vertical);
        const cross = dx ? Math.abs(vertical) : Math.abs(horizontal);
        return forward ? { element, distance: distance + cross * 2 } : null;
      })
      .filter((item): item is { element: HTMLElement; distance: number } => item !== null)
      .sort((a, b) => a.distance - b.distance);
    ranked[0]?.element.focus();
  };
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
