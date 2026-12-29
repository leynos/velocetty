/**
 * @file Verifies Term quick-edit copy and paste use the main-process clipboard.
 *
 * Electron 44 removed the renderer `clipboard` module (RFC 0019), so the
 * component must route both directions through the transport instead of
 * reaching for a renderer-side clipboard API.
 *
 * Cross-links:
 * - Component: `lib/components/term.tsx`
 * - Harness: `test/testUtils/term-harness.ts`
 */
import {describe, expect, mock, spyOn, test} from 'bun:test';

import {withTermTestHarness} from '../testUtils/term-harness';

/** The slice of a React mouse event the quick-edit path reads. */
type QuickEditMouseEvent = Pick<React.MouseEvent, 'button'>;

type QuickEditTerm = {
  props: {quickEdit: boolean; copyOnSelect: boolean};
  term: {
    hasSelection: () => boolean;
    getSelection: () => string;
    clearSelection: () => void;
    paste: (data: string) => void;
  };
  onMouseUp: (e: QuickEditMouseEvent) => void;
};

/**
 * Minimal right-click event for the quick-edit mouse-up path.
 *
 * Quick edit reads only `button`, so the double supplies that single field
 * rather than a full React synthetic event with a live DOM target.
 */
const rightClick = (): QuickEditMouseEvent => ({button: 2});

/** Builds a Term instance whose terminal reports `hasSelection`. */
const buildQuickEditHarness = (termInstance: QuickEditTerm, hasSelection: boolean) => {
  termInstance.props = {quickEdit: true, copyOnSelect: false};
  termInstance.term = {
    hasSelection: () => hasSelection,
    getSelection: () => 'selected text',
    clearSelection: mock(() => {}),
    paste: mock(() => {})
  };
  return termInstance;
};

/** Lets the awaited clipboard reads settle before assertions run. */
const flushClipboardReads = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('Term quick-edit clipboard routing', () => {
  test('copies the selection through the main process when one exists', () =>
    withTermTestHarness(({createTermInstance, transportMock}) => {
      const termInstance = buildQuickEditHarness(createTermInstance<QuickEditTerm>('uid-quick-edit'), true);

      termInstance.onMouseUp(rightClick());

      expect(transportMock.invoke).toHaveBeenCalledWith('clipboard.writeText', 'selected text');
      expect(termInstance.term.clearSelection).toHaveBeenCalledTimes(1);
      expect(transportMock.invoke).not.toHaveBeenCalledWith('clipboard.readText');
    }));

  test('pastes clipboard text when quick edit finds no selection', () =>
    withTermTestHarness(async ({createTermInstance, transportMock}) => {
      const termInstance = buildQuickEditHarness(createTermInstance<QuickEditTerm>('uid-quick-edit'), false);
      transportMock.invoke.mockImplementation(async () => 'clipboard text');

      termInstance.onMouseUp(rightClick());
      await flushClipboardReads();

      expect(transportMock.invoke).toHaveBeenCalledWith('clipboard.readText');
      expect(termInstance.term.paste).toHaveBeenCalledWith('clipboard text');
    }));

  test('logs rather than rethrows when the copy write rejects', () =>
    withTermTestHarness(async ({createTermInstance, transportMock}) => {
      const termInstance = buildQuickEditHarness(createTermInstance<QuickEditTerm>('uid-quick-edit'), true);
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
      transportMock.invoke.mockImplementation(async () => {
        throw new Error('ipc unavailable');
      });

      try {
        termInstance.onMouseUp(rightClick());
        await flushClipboardReads();

        expect(warnSpy).toHaveBeenCalledWith('Failed to copy the selection to the clipboard.', expect.any(Error));
        expect(termInstance.term.clearSelection).toHaveBeenCalledTimes(1);
      } finally {
        warnSpy.mockRestore();
      }
    }));
});

test('right-click over a link bypasses Quick Edit even when the selection is empty', () =>
  withTermTestHarness(async ({createTermInstance, transportMock}) => {
    const pane = buildQuickEditHarness(createTermInstance<QuickEditTerm>('link-pane'), false);
    const screen = document.createElement('div');
    const event = new globalThis.window.MouseEvent('mouseup', {button: 2});
    screen.dispatchEvent(event);
    const link = {text: 'https://example.org/', range: {start: {x: 1, y: 1}, end: {x: 20, y: 1}}};
    const providers = [
      {
        _bufferService: {},
        _optionsService: {},
        _oscLinkService: {},
        provideLinks: (_row: number, done: (links: unknown[]) => void) => done([])
      },
      {kind: 'velocetty-web', provideLinks: (_row: number, done: (links: unknown[]) => void) => done([link])}
    ];
    Object.assign(pane.term, {
      cols: 80,
      rows: 24,
      buffer: {active: {viewportY: 0}},
      _core: {screenElement: screen, _mouseService: {getCoords: () => [1, 1]}, linkifier2: {_linkProviders: providers}}
    });
    const click = {button: 2, nativeEvent: event};
    pane.onMouseUp(click);
    await flushClipboardReads();
    expect(transportMock.invoke).not.toHaveBeenCalledWith('clipboard.readText');
    expect(pane.term.paste).not.toHaveBeenCalled();
  }));
