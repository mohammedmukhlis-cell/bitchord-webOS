// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { closeTopWebOSOverlay, topWebOSOverlay } from './webosNav';
import { useUi } from '@/state/ui';

afterEach(() => {
  document.body.innerHTML = '';
  useUi.setState({ fullScreen: false, fullScreenPhase: 'closed', sidePanel: null });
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
