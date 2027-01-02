/** @file Pin both fixture fallback labels and the legacy add-on installation. */
import {expect, test} from 'bun:test';
import {selectFallback as selectDom} from '../browser-terminal/dom-fallback';
import {setupHappyDom} from '../testUtils/happy-dom';

test('legacy panes install Canvas and scoped panes retain the DOM renderer', async () => {
  const cleanup = await setupHappyDom();
  try {
    const {selectFallback: selectCanvas} = await import('../browser-terminal/fallback');
    const {CanvasAddon} = await import('xterm-addon-canvas');
    const installed: unknown[] = [];
    expect(selectCanvas({loadAddon: (addon) => installed.push(addon)})).toBe('Canvas');
    expect(installed).toHaveLength(1);
    expect(installed[0]).toBeInstanceOf(CanvasAddon);
    expect(selectDom()).toBe('DOM');
  } finally {
    cleanup();
  }
});
