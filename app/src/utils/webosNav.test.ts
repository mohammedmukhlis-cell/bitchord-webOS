// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeTopWebOSOverlay, initWebOSRemote, topWebOSOverlay } from './webosNav';
import { useUi } from '@/state/ui';

function key(keyCode: number, keyName = '') {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'keyCode', { get: () => keyCode });
  Object.defineProperty(event, 'key', { get: () => keyName });
  window.dispatchEvent(event);
}

function layout(element: HTMLElement, x: number, y: number, width = 40, height = 40) {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    x, y, left: x, top: y, right: x + width, bottom: y + height, width, height, toJSON() { return {}; },
  } as DOMRect);
}

beforeEach(() => {
  Object.defineProperty(window, 'webOSSystem', { configurable: true, value: {} });
});

afterEach(() => {
  document.body.innerHTML = '';
  useUi.setState({ fullScreen: false, fullScreenPhase: 'closed', sidePanel: null });
  vi.restoreAllMocks();
});

describe('webOS overlay helpers', () => {
  it('prefers a menu over fullscreen and the side panel', () => {
    document.body.innerHTML = `
      <aside aria-label="Lyrics"></aside>
      <div data-full-screen role="dialog"></div>
      <div role="menu"></div>
    `;
    expect(topWebOSOverlay()?.getAttribute('role')).toBe('menu');
  });

  it('closes fullscreen before navigating away', () => {
    document.body.innerHTML = `<div data-full-screen role="dialog"></div>`;
    useUi.setState({ fullScreen: true, fullScreenPhase: 'open' });
    expect(closeTopWebOSOverlay()).toBe(true);
    expect(useUi.getState().fullScreenPhase).toBe('closing');
  });
});

describe('webOS remote keys', () => {
  it('calls only onPlay for the Play key and only onPause for the Pause key', () => {
    const onPlay = vi.fn();
    const onPause = vi.fn();
    const onPlayPause = vi.fn();
    const stop = initWebOSRemote({ onBack: vi.fn(), onPlay, onPause, onPlayPause });
    key(415);
    key(19);
    expect(onPlay).toHaveBeenCalledTimes(1);
    expect(onPause).toHaveBeenCalledTimes(1);
    expect(onPlayPause).not.toHaveBeenCalled();
    stop();
  });

  it('seeks with Rewind and FastForward', () => {
    const onSeekBy = vi.fn();
    const stop = initWebOSRemote({ onBack: vi.fn(), onSeekBy });
    key(417);
    key(412);
    expect(onSeekBy.mock.calls).toEqual([[10], [-10]]);
    stop();
  });

  it('closes a menu on Back instead of navigating away', () => {
    document.body.innerHTML = `<div role="menu"><button>Item</button></div>`;
    const onBack = vi.fn();
    const escape = vi.fn();
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') escape();
    });
    const stop = initWebOSRemote({ onBack });
    key(461);
    expect(escape).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
    stop();
  });

  it('keeps D-pad focus inside the active overlay and skips hidden controls', () => {
    document.body.innerHTML = `
      <button id="outside">Outside</button>
      <div role="dialog">
        <button id="first">First</button>
        <button id="hidden" style="opacity:0">Hidden</button>
        <button id="second">Second</button>
      </div>
    `;
    const first = document.getElementById('first') as HTMLButtonElement;
    const hidden = document.getElementById('hidden') as HTMLButtonElement;
    const second = document.getElementById('second') as HTMLButtonElement;
    const outside = document.getElementById('outside') as HTMLButtonElement;
    layout(first, 0, 0);
    layout(hidden, 50, 0);
    layout(second, 100, 0);
    layout(outside, 200, 0);
    first.focus();
    const stop = initWebOSRemote({ onBack: vi.fn() });
    key(0, 'ArrowRight');
    expect(document.activeElement).toBe(second);
    expect(document.activeElement).not.toBe(hidden);
    expect(document.activeElement).not.toBe(outside);
    stop();
  });

  it('lets Up and Down leave a text field and the volume slider', () => {
    document.body.innerHTML = `
      <input id="search" type="search" value="ab" />
      <input id="volume" type="range" />
      <button id="below">Below</button>
    `;
    const search = document.getElementById('search') as HTMLInputElement;
    const volume = document.getElementById('volume') as HTMLInputElement;
    const below = document.getElementById('below') as HTMLButtonElement;
    layout(search, 0, 0, 120, 32);
    layout(volume, 0, 40, 120, 24);
    layout(below, 0, 80);
    const stop = initWebOSRemote({ onBack: vi.fn() });
    search.focus();
    search.setSelectionRange(1, 1);
    key(0, 'ArrowLeft');
    expect(document.activeElement).toBe(search);
    key(0, 'ArrowDown');
    expect(document.activeElement).toBe(volume);
    key(0, 'ArrowDown');
    expect(document.activeElement).toBe(below);
    stop();
  });
});
