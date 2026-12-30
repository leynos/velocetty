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
import {legacy_createStore as createStore} from 'redux';
import {asProfileId, asSessionId} from '@shared/types/common';
import {SESSION_ADD} from '@shared/constants/sessions';
import {describe, expect, mock, spyOn, test} from 'bun:test';
import {isFunction, isObject} from '@shared/types/guards';
import type {LinkTarget, TerminalMenuArgs} from '@shared/types/links';

import {withTermTestHarness} from '../testUtils/term-harness';
import {macControlClick} from '../testUtils/link-activation-events';
import type {HyperDispatch, HyperState} from '../../typings/hyper';

/** The slice of a React mouse event the quick-edit path reads. */
type QuickEditMouseEvent = Pick<React.MouseEvent, 'button' | 'nativeEvent'> & {shiftKey?: boolean};
type MouseDownCaptureEvent = Pick<React.MouseEvent, 'button' | 'ctrlKey' | 'nativeEvent' | 'stopPropagation'>;
type ContextMenuCaptureEvent = Pick<React.MouseEvent, 'nativeEvent' | 'preventDefault' | 'stopPropagation'>;

type QuickEditTerm = {
  props: {
    isMac: boolean;
    quickEdit: boolean;
    copyOnSelect: boolean;
    onContextMenu: (...args: TerminalMenuArgs) => void;
  };
  term: {
    hasSelection: () => boolean;
    getSelection: () => string;
    clearSelection: () => void;
    paste: (data: string) => void;
  };
  onMouseUp: (e: QuickEditMouseEvent) => void;
  onMouseDownCapture: (event: MouseDownCaptureEvent) => void;
  onContextMenuCapture: (event: ContextMenuCaptureEvent) => void;
};

type LinkScreenOptions = Readonly<{
  type: 'mouseup' | 'mousedown' | 'contextmenu';
  button?: number;
  ctrlKey?: boolean;
  hasLink?: boolean;
  mouseTrackingMode?: string;
  event?: MouseEvent;
}>;

type LinkScreenFixture = Readonly<{event: MouseEvent; target: LinkTarget}>;

type EffectAction = Readonly<{effect: () => void}>;

const quickEditEnabledState = async (): Promise<HyperState> => {
  const {default: reducer} = await import('../../lib/reducers');
  const store = createStore(reducer);
  for (const uid of ['quick-edit-link', 'logs']) {
    store.dispatch({
      type: SESSION_ADD,
      uid: asSessionId(uid),
      profile: asProfileId('default'),
      shell: null,
      pid: null,
      cols: null,
      rows: null,
      activeUid: null,
      now: 1
    });
  }
  const state = store.getState();
  return {...state, ui: state.ui.set('quickEdit', true)};
};

const hasEffect = (value: unknown): value is EffectAction =>
  isObject(value) && 'effect' in value && isFunction(value.effect);

const link = {text: 'https://example.org/', range: {start: {x: 1, y: 1}, end: {x: 20, y: 1}}};

/** Build a real screen target and the pinned xterm provider shape for link hits. */
function linkScreen(pane: QuickEditTerm, options: LinkScreenOptions): LinkScreenFixture {
  const screen = document.createElement('div');
  const event =
    options.event ??
    new globalThis.window.MouseEvent(options.type, {
      button: options.button ?? 0,
      ctrlKey: options.ctrlKey ?? false,
      bubbles: true,
      cancelable: true
    });
  screen.dispatchEvent(event);
  const providers = [
    {
      _bufferService: {},
      _optionsService: {},
      _oscLinkService: {},
      provideLinks: (_row: number, done: (links: unknown[]) => void) => done([])
    },
    {
      kind: 'velocetty-web',
      provideLinks: (_row: number, done: (links: unknown[]) => void) => done(options.hasLink === false ? [] : [link])
    }
  ];
  Object.assign(pane.term, {
    cols: 80,
    rows: 24,
    modes: {mouseTrackingMode: options.mouseTrackingMode ?? 'none'},
    buffer: {active: {viewportY: 0}},
    _core: {
      screenElement: screen,
      _mouseService: {getCoords: () => [1, 1]},
      _linkProviderService: {linkProviders: providers}
    }
  });
  return {event, target: {kind: 'plain', url: link.text}};
}

function propagationFor(event: MouseEvent) {
  let stopped = false;
  return {
    stop: mock(() => {
      stopped = true;
      event.stopPropagation();
    }),
    wasStopped: () => stopped
  };
}

/** Minimal right-click event for the quick-edit mouse-up path. */
const rightClick = (): QuickEditMouseEvent => ({
  button: 2,
  nativeEvent: new globalThis.window.MouseEvent('mouseup', {button: 2})
});

/** Builds a Term instance whose terminal reports `hasSelection`. */
const buildQuickEditHarness = (termInstance: QuickEditTerm, hasSelection: boolean, isMac = true) => {
  let selection = hasSelection ? 'selected text' : '';
  termInstance.props = {isMac, quickEdit: true, copyOnSelect: false, onContextMenu: mock(() => {})};
  termInstance.term = {
    hasSelection: () => selection.length > 0,
    getSelection: () => selection,
    clearSelection: mock(() => {
      selection = '';
    }),
    paste: mock(() => {})
  };
  return termInstance;
};

/** Lets the awaited clipboard reads settle before assertions run. */
const flushClipboardReads = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('Term quick-edit clipboard routing', () => {
  for (const hasSelection of [false, true]) {
    test(`Shift-right-click leaves the clipboard alone with selection = ${hasSelection}`, () =>
      withTermTestHarness(({createTermInstance, transportMock}) => {
        const term = buildQuickEditHarness(createTermInstance<QuickEditTerm>('menu'), hasSelection);
        term.props.copyOnSelect = true;
        term.onMouseUp({...rightClick(), shiftKey: true});
        expect(transportMock.invoke).not.toHaveBeenCalled();
        expect(term.term.hasSelection()).toBe(hasSelection);
      }));
  }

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
    const {event} = linkScreen(pane, {type: 'mouseup', button: 2});
    pane.onMouseUp({button: 2, nativeEvent: event});
    await flushClipboardReads();
    expect(transportMock.invoke).not.toHaveBeenCalledWith('clipboard.readText');
    expect(pane.term.paste).not.toHaveBeenCalled();
  }));

for (const {scenario, options, shouldStop} of [
  {scenario: 'a resolved link', options: {}, shouldStop: true},
  {scenario: 'a mouse-tracked terminal', options: {mouseTrackingMode: 'x10'}, shouldStop: false},
  {scenario: 'a cell without a link', options: {hasLink: false}, shouldStop: false}
] as const) {
  test(`macOS Control-click preserves selection on ${scenario} (stop propagation: ${shouldStop})`, () =>
    withTermTestHarness(({createTermInstance}) => {
      const pane = buildQuickEditHarness(createTermInstance<QuickEditTerm>('control-click'), true);
      const controlClick = new globalThis.window.MouseEvent('mousedown', {
        ...macControlClick,
        bubbles: true,
        cancelable: true
      });
      const {event} = linkScreen(pane, {type: 'mousedown', event: controlClick, ...options});
      const selectionBefore = pane.term.getSelection();
      const propagation = propagationFor(event);

      pane.onMouseDownCapture({
        button: macControlClick.button,
        ctrlKey: macControlClick.ctrlKey,
        nativeEvent: event,
        stopPropagation: propagation.stop
      });

      expect(propagation.wasStopped()).toBe(shouldStop);
      expect(pane.term.getSelection()).toBe(selectionBefore);
      expect(pane.term.clearSelection).not.toHaveBeenCalled();
    }));
}

test('non-macOS Control-click leaves terminal link event routing unchanged', () =>
  withTermTestHarness(({createTermInstance}) => {
    const pane = buildQuickEditHarness(createTermInstance<QuickEditTerm>('linux-control-click'), true, false);
    const {event} = linkScreen(pane, {type: 'mousedown', button: 0, ctrlKey: true});
    const propagation = propagationFor(event);

    pane.onMouseDownCapture({button: 0, ctrlKey: true, nativeEvent: event, stopPropagation: propagation.stop});

    expect(propagation.wasStopped()).toBe(false);
    expect(pane.term.getSelection()).toBe('selected text');
  }));

for (const hasLink of [true, false]) {
  const behaviour = hasLink ? 'forwards a resolved link target' : 'leaves an ordinary cell to xterm';
  test(`the terminal context-menu capture ${behaviour}`, () =>
    withTermTestHarness(({createTermInstance}) => {
      const pane = buildQuickEditHarness(createTermInstance<QuickEditTerm>('context-menu'), true);
      const {event, target} = linkScreen(pane, {type: 'contextmenu', button: 2, hasLink});
      const preventDefault = mock(() => event.preventDefault());
      const propagation = propagationFor(event);

      pane.onContextMenuCapture({nativeEvent: event, preventDefault, stopPropagation: propagation.stop});

      expect(preventDefault).toHaveBeenCalledTimes(hasLink ? 1 : 0);
      expect(event.defaultPrevented).toBe(hasLink);
      expect(propagation.wasStopped()).toBe(hasLink);
      if (hasLink) expect(pane.props.onContextMenu).toHaveBeenCalledWith('selected text', target);
      else expect(pane.props.onContextMenu).not.toHaveBeenCalled();
    }));
}

test('openContextMenu emits a link menu while Quick Edit is enabled', () =>
  withTermTestHarness(async ({transportMock}) => {
    const {openContextMenu} = await import('../../lib/actions/ui');
    const dispatch = mock<HyperDispatch>(() => {});
    const linkTarget: LinkTarget = {kind: 'plain', url: 'https://example.org/'};

    const state = await quickEditEnabledState();
    openContextMenu('quick-edit-link', 'selected text', linkTarget)(dispatch, () => state);
    const action = dispatch.mock.calls[0]?.[0];
    if (!hasEffect(action)) throw new Error('Expected the context-menu action effect');
    action.effect();

    expect(transportMock.emit).toHaveBeenCalledWith('open context menu', {
      selection: 'selected text',
      link: linkTarget,
      uid: 'quick-edit-link',
      source: expect.any(String),
      destinations: [{target: expect.any(String), number: 2, title: ''}]
    });
  }));
