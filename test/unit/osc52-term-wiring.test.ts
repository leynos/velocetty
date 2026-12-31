/** @file Guard Term-owned OSC 52 lifetime and reply routing wiring.
 * Exercise term.tsx with the pane adapter from term-clipboard-handler.ts.
 */
import {expect, test} from 'bun:test';

import type {ClipboardDiagnostic} from '../../lib/utils/osc52-diagnostics';
import {createWindowClipboardConsentLimiter} from '../../lib/utils/osc52';
import {withTermTestHarness, type TermTestHarness} from '../testUtils/term-harness';

type Disposable = Readonly<{dispose: () => void}>;
type OscHandler = (data: string) => Promise<boolean>;

type Osc52Term = {
  props: {
    uid: string;
    isTermActive: boolean;
    isActiveRootGroup: boolean;
    isSettingsSurfaceActive: boolean;
    clipboardServices: null | {
      limiter: ReturnType<typeof createWindowClipboardConsentLimiter>;
      report: (reason: ClipboardDiagnostic) => void;
    };
    onTitle: (title: string) => void;
    onActive: () => void;
    onData: (data: string) => void;
    onResize: (cols: number, rows: number) => void;
    ref_: (uid: string, term: Osc52Term | null) => void;
  };
  term: {
    parser: {registerOscHandler: (id: number, handler: OscHandler) => Disposable};
    textarea: HTMLElement;
    cols: number;
    rows: number;
    onTitleChange: (listener: (title: string) => void) => Disposable;
    onData: (listener: (data: string) => void) => Disposable;
    onBell: (listener: () => void) => void;
    onResize: (listener: (size: {cols: number; rows: number}) => void) => Disposable;
  };
  searchAddon: {onDidChangeResults: (listener: (results: unknown) => void) => Disposable};
  termRef: HTMLElement | null;
  termWrapperRef: HTMLElement | null;
  disposableListeners: Disposable[];
  setupTerminalEventListeners: () => void;
  componentWillUnmount: () => void;
};

type MountedOsc52Term = Readonly<{term: Osc52Term; handler: () => OscHandler; unmount: () => void}>;

const noopDisposable = (): Disposable => ({dispose: () => {}});
const clipboardModeChannel = 'clipboard.getSessionOsc52Mode';
const clipboardReadChannel = 'clipboard.readText';
const syntheticClipboardText = 'synthetic clipboard text';
const clipboardReadRequest = 'c;?';
const requestingPaneUid = 'requesting-pane';
const firstPaneUid = 'first-pane';
const secondPaneUid = 'second-pane';
const dataEvent = 'data';

type PaneUid = typeof requestingPaneUid | typeof firstPaneUid | typeof secondPaneUid;

function mountOsc52Term(term: Osc52Term, uid: PaneUid): MountedOsc52Term {
  const wrapper = document.createElement('div');
  document.body.append(wrapper);
  let handler: OscHandler | undefined;
  term.props = {
    uid,
    clipboardServices: term.props.clipboardServices,
    isTermActive: true,
    isActiveRootGroup: true,
    isSettingsSurfaceActive: false,
    onTitle: () => {},
    onActive: () => {},
    onData: () => {},
    onResize: () => {},
    ref_: () => {}
  };
  term.termWrapperRef = wrapper;
  term.term = {
    parser: {
      registerOscHandler: (_id, registered) => {
        handler = registered;
        return noopDisposable();
      }
    },
    textarea: wrapper,
    cols: 80,
    rows: 24,
    onTitleChange: () => noopDisposable(),
    onData: () => noopDisposable(),
    onBell: () => {},
    onResize: () => noopDisposable()
  };
  term.searchAddon = {onDidChangeResults: () => noopDisposable()};
  term.setupTerminalEventListeners();
  let isUnmounted = false;
  return {
    term,
    handler: () => {
      if (!handler) throw new Error('Term did not register an OSC 52 handler');
      return handler;
    },
    unmount: () => {
      if (isUnmounted) return;
      isUnmounted = true;
      term.componentWillUnmount();
      wrapper.remove();
    }
  };
}

function configureAskClipboard(transportMock: TermTestHarness['transportMock']) {
  transportMock.invoke.mockImplementation(async (channel: string) =>
    channel === clipboardModeChannel ? 'ask' : syntheticClipboardText
  );
}

function waitForDialogOrHandler(handlerPromise: Promise<boolean>): Promise<HTMLDialogElement> {
  const existing = document.querySelector<HTMLDialogElement>('dialog[data-osc52]');
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve, reject) => {
    const MutationObserverConstructor = document.defaultView?.MutationObserver;
    if (!MutationObserverConstructor) {
      reject(new Error('Happy DOM did not provide a MutationObserver'));
      return;
    }
    const observer = new MutationObserverConstructor(() => {
      const dialog = document.querySelector<HTMLDialogElement>('dialog[data-osc52]');
      if (!dialog) return;
      observer.disconnect();
      resolve(dialog);
    });
    observer.observe(document.body, {childList: true, subtree: true});
    void handlerPromise.then(
      () => {
        observer.disconnect();
        reject(new Error('OSC 52 handler completed without presenting consent'));
      },
      (error: unknown) => {
        observer.disconnect();
        reject(error);
      }
    );
  });
}

test('Term unmount aborts pending consent before clipboard read or pane reply', () =>
  withTermTestHarness(async ({createTermInstance, transportMock}) => {
    configureAskClipboard(transportMock);
    const mounted = mountOsc52Term(createTermInstance<Osc52Term>(requestingPaneUid), requestingPaneUid);
    try {
      const pending = mounted.handler()(clipboardReadRequest);
      await waitForDialogOrHandler(pending);

      mounted.unmount();
      await pending;

      expect(document.querySelector('dialog[data-osc52]')).toBeNull();
      expect(transportMock.invoke).not.toHaveBeenCalledWith(clipboardReadChannel);
      expect(transportMock.emit.mock.calls.filter(([event]) => event === dataEvent)).toEqual([]);
    } finally {
      mounted.unmount();
    }
  }));

test('Term consumes OSC 52 without clipboard access when no provider is mounted', () =>
  withTermTestHarness(async ({createTermInstance, transportMock}) => {
    const term = createTermInstance<Osc52Term>(requestingPaneUid);
    term.props.clipboardServices = null;
    const mounted = mountOsc52Term(term, requestingPaneUid);
    try {
      for (const request of [clipboardReadRequest, 'c;YQ==']) {
        expect(await mounted.handler()(request)).toBe(true);
      }
      expect(transportMock.invoke).not.toHaveBeenCalled();
      expect(transportMock.emit.mock.calls.filter(([event]) => event === dataEvent)).toEqual([]);
    } finally {
      mounted.unmount();
    }
  }));

for (const override of [{isTermActive: false}, {isActiveRootGroup: false}, {isSettingsSurfaceActive: true}]) {
  for (const [mode, request] of [
    ['ask', clipboardReadRequest],
    ['write', 'c;YQ==']
  ] as const) {
    test(`Term blocks ${mode} when ${JSON.stringify(override)}`, () =>
      withTermTestHarness(async ({createTermInstance, transportMock}) => {
        transportMock.invoke.mockImplementation(async (channel: string) =>
          channel === clipboardModeChannel ? mode : syntheticClipboardText
        );
        const term = createTermInstance<Osc52Term>(requestingPaneUid);
        const mounted = mountOsc52Term(term, requestingPaneUid);
        try {
          term.props = {...term.props, ...override};
          await mounted.handler()(request);
          expect(document.querySelector('dialog[data-osc52]')).toBeNull();
          const channels = transportMock.invoke.mock.calls.map(([channel]) => channel);
          expect(channels).not.toContain(clipboardReadChannel);
          expect(channels).not.toContain('clipboard.writeText');
          expect(transportMock.emit.mock.calls.filter(([event]) => event === dataEvent)).toEqual([]);
        } finally {
          mounted.unmount();
        }
      }));
  }
}

for (const selector of ['c', '']) {
  test(`Term preserves selector '${selector}' and replies only to the requesting pane UID`, () =>
    withTermTestHarness(async ({createTermInstance, transportMock}) => {
      configureAskClipboard(transportMock);
      const mounted = mountOsc52Term(createTermInstance<Osc52Term>(requestingPaneUid), requestingPaneUid);
      try {
        const pending = mounted.handler()(`${selector};?`);
        const dialog = await waitForDialogOrHandler(pending);
        const approve = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(
          (button) => button.textContent === 'Send once'
        );
        if (!approve) throw new Error('Missing synthetic clipboard consent action');
        approve.click();
        await pending;

        expect(transportMock.emit.mock.calls.filter(([event]) => event === dataEvent)).toEqual([
          [dataEvent, {uid: requestingPaneUid, data: `\x1B]52;${selector};${btoa(syntheticClipboardText)}\x1B\\`}]
        ]);
        expect(transportMock.invoke).toHaveBeenCalledWith(clipboardReadChannel);
      } finally {
        mounted.unmount();
      }
    }));
}

test('two Term instances share one injected window consent budget', () =>
  withTermTestHarness(async ({createTermInstance, transportMock}) => {
    configureAskClipboard(transportMock);
    const diagnostics: string[] = [];
    const clipboardServices = {
      limiter: createWindowClipboardConsentLimiter(),
      report: (reason: ClipboardDiagnostic) => diagnostics.push(reason)
    };
    const first = mountOsc52Term(createTermInstance<Osc52Term>(firstPaneUid, clipboardServices), firstPaneUid);
    const second = mountOsc52Term(createTermInstance<Osc52Term>(secondPaneUid, clipboardServices), secondPaneUid);
    try {
      const firstPending = first.handler()(clipboardReadRequest);
      const dialog = await waitForDialogOrHandler(firstPending);
      const secondPending = second.handler()(clipboardReadRequest);
      await secondPending;

      expect(document.querySelectorAll('dialog[data-osc52]')).toHaveLength(1);
      expect(diagnostics).toContain('prompt-rate-limited');
      expect(transportMock.invoke).not.toHaveBeenCalledWith(clipboardReadChannel);

      const approve = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(
        (button) => button.textContent === 'Send once'
      );
      if (!approve) throw new Error('Missing synthetic clipboard consent action');
      approve.click();
      await firstPending;

      expect(transportMock.emit.mock.calls.filter(([event]) => event === dataEvent)).toEqual([
        [dataEvent, {uid: firstPaneUid, data: `\x1B]52;c;${btoa(syntheticClipboardText)}\x1B\\`}]
      ]);
    } finally {
      first.unmount();
      second.unmount();
    }
  }));
