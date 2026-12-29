/** @file Guard Term-owned OSC 52 lifetime and reply routing wiring. */
import {expect, test} from 'bun:test';

import {withTermTestHarness} from '../testUtils/term-harness';

type Disposable = Readonly<{dispose: () => void}>;
type OscHandler = (data: string) => Promise<boolean>;

type Osc52Term = {
  props: {
    uid: string;
    isTermActive: boolean;
    isActiveRootGroup: boolean;
    isSettingsSurfaceActive: boolean;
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

function mountOsc52Term(term: Osc52Term, uid: string): MountedOsc52Term {
  const wrapper = document.createElement('div');
  document.body.append(wrapper);
  let handler: OscHandler | undefined;
  term.props = {
    uid,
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
    transportMock.invoke.mockImplementation(async (channel: string) =>
      channel === 'clipboard.getSessionOsc52Mode' ? 'ask' : 'synthetic clipboard text'
    );
    const mounted = mountOsc52Term(createTermInstance<Osc52Term>('requesting-pane'), 'requesting-pane');
    try {
      const pending = mounted.handler()('c;?');
      await waitForDialogOrHandler(pending);

      mounted.unmount();
      await pending;

      expect(document.querySelector('dialog[data-osc52]')).toBeNull();
      expect(transportMock.invoke).not.toHaveBeenCalledWith('clipboard.readText');
      expect(transportMock.emit.mock.calls.filter(([event]) => event === 'data')).toEqual([]);
    } finally {
      mounted.unmount();
    }
  }));

test('Term sends the OSC 52 reply only to the requesting pane UID', () =>
  withTermTestHarness(async ({createTermInstance, transportMock}) => {
    transportMock.invoke.mockImplementation(async (channel: string) =>
      channel === 'clipboard.getSessionOsc52Mode' ? 'ask' : 'synthetic clipboard text'
    );
    const mounted = mountOsc52Term(createTermInstance<Osc52Term>('requesting-pane'), 'requesting-pane');
    try {
      const pending = mounted.handler()('c;?');
      const dialog = await waitForDialogOrHandler(pending);
      const approve = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(
        (button) => button.textContent === 'Send once'
      );
      if (!approve) throw new Error('Missing synthetic clipboard consent action');
      approve.click();
      await pending;

      expect(transportMock.emit.mock.calls.filter(([event]) => event === 'data')).toEqual([
        ['data', {uid: 'requesting-pane', data: '\x1B]52;c;c3ludGhldGljIGNsaXBib2FyZCB0ZXh0\x1B\\'}]
      ]);
      expect(transportMock.invoke).toHaveBeenCalledWith('clipboard.readText');
    } finally {
      mounted.unmount();
    }
  }));
