/** @file Prove terminal initialization loads and guards image support. */
import {expect, test} from 'bun:test';

import {readSixelMetrics} from '../../lib/utils/sixel-bounds';
import {createTermTestHarness} from '../testUtils/term-harness';

type TestHandler = {
  _dec: {width: number; height: number; release: () => void};
  unhook: (success: boolean) => boolean;
};

type TerminalSetupSurface = {
  props: {imageSupport: boolean; padding: string; isTermActive: boolean; webLinksActivationKey?: string};
  term: {
    element: HTMLElement;
    unicode: {activeVersion: string};
    attachCustomKeyEventHandler: (handler: (event: KeyboardEvent) => boolean) => void;
    loadAddon: (addon: unknown) => void;
    open: (element: HTMLElement) => void;
  };
  fitAddon: {fit: () => void};
  searchAddon: object;
  initializeTerminal: () => void;
  syncRendererForVisibility: () => void;
};

function createTerminalSurface(loadAddon: (addon: unknown) => void): TerminalSetupSurface['term'] {
  return {
    element: document.createElement('div'),
    unicode: {activeVersion: ''},
    attachCustomKeyEventHandler: () => {},
    loadAddon,
    open: () => {}
  };
}

test('terminal initialization installs the image guard with the production pixel budget', async () => {
  const actions: string[] = [];
  const handler: TestHandler = {
    _dec: {width: 0, height: 33, release: () => actions.push('release')},
    unhook: () => {
      actions.push('publish');
      return true;
    }
  };
  let pixelLimit = 0;

  class Images {
    readonly _handlers = new Map([['sixel', handler]]);
    constructor(options: {pixelLimit: number}) {
      pixelLimit = options.pixelLimit;
    }
    dispose() {
      actions.push('dispose');
    }
  }

  const harness = await createTermTestHarness('term_sixel_wiring', Images);
  try {
    const loadedAddons: unknown[] = [];
    const term = harness.createTermInstance<TerminalSetupSurface>('sixel-wiring');
    term.props = {imageSupport: true, padding: '0px', isTermActive: false};
    term.term = createTerminalSurface((addon) => loadedAddons.push(addon));
    term.fitAddon = {fit: () => {}};
    term.searchAddon = {};
    term.syncRendererForVisibility = () => {};

    term.initializeTerminal();

    expect(pixelLimit).toBe(16_777_216);
    expect(loadedAddons.some((addon) => addon instanceof Images)).toBe(true);
    expect(handler.unhook(true)).toBe(true);
    expect(actions).toEqual(['release']);
    const first = readSixelMetrics(term.term);
    expect(first).toMatchObject({rejected: 1, widthRejected: 1, suppressedWarnings: 0, disabledHandlers: 0});
    expect(Object.isFrozen(first)).toBe(true);
    handler.unhook(true);
    expect(readSixelMetrics(term.term)).toMatchObject({rejected: 2, suppressedWarnings: 1});
    expect(first).toMatchObject({rejected: 1, suppressedWarnings: 0});
  } finally {
    harness.cleanup();
  }
});

test('terminal initialization skips image construction when imageSupport is disabled', async () => {
  let imageAddonLoads = 0;

  class Images {
    constructor(_options: {pixelLimit: number}) {
      imageAddonLoads += 1;
    }
    dispose() {}
  }

  const harness = await createTermTestHarness('term_sixel_disabled', Images);
  try {
    const term = harness.createTermInstance<TerminalSetupSurface>('sixel-disabled');
    term.props = {imageSupport: false, padding: '0px', isTermActive: false};
    term.term = createTerminalSurface(() => {});
    term.fitAddon = {fit: () => {}};
    term.searchAddon = {};
    term.syncRendererForVisibility = () => {};

    term.initializeTerminal();

    expect(imageAddonLoads).toBe(0);
    expect(readSixelMetrics(term.term)).toBeUndefined();
  } finally {
    harness.cleanup();
  }
});
