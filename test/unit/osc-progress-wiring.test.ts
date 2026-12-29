/** @file Guard terminal mount and session removal progress wiring. */
import {expect, mock, test} from 'bun:test';
import type {ProgressHandle} from '../../lib/progress/progress-adapter';
import type {IProgressState} from '@xterm/addon-progress';
import {registerModuleMock} from '../testUtils/mock-module';
import {withTermTestHarness} from '../testUtils/term-harness';

function observeAddon() {
  let emit: ((state: IProgressState) => void) | undefined;
  const disposed = mock(() => {});
  const unsubscribed = mock(() => {});
  registerModuleMock('@xterm/addon-progress', () => ({
    ProgressAddon: class {
      listener: ((state: IProgressState) => void) | undefined;
      activate() {}
      onChange(listener: (state: IProgressState) => void) {
        this.listener = listener;
        emit = listener;
        return {
          dispose: () => {
            unsubscribed();
            this.listener = undefined;
          }
        };
      }
      dispose() {
        disposed();
        this.listener = undefined;
      }
    }
  }));
  return {disposed, unsubscribed, emit: (state: IProgressState) => emit?.(state)};
}

test('Term mount forwards OSC progress with the owning session uid', () => {
  const {disposed, unsubscribed, emit} = observeAddon();
  return withTermTestHarness(({createTermInstance}) => {
    const notices = mock(() => {});
    const terminal = {loadAddon: mock(() => {})};
    function mount(onProgress: () => void, progressHandle?: ProgressHandle | null) {
      const pane = createTermInstance('progress-owner');
      Object.assign(pane.props, {colors: {}, modifierKeys: {}, onProgress, term: terminal, progressHandle});
      Object.assign(pane, {
        initializeTerminal() {},
        setupTerminalEventListeners() {},
        setupWindowEventListeners() {},
        finalizeTerminalMount() {},
        syncOutputVisibility() {}
      });
      const oldAudio = Object.getOwnPropertyDescriptor(globalThis, 'Audio');
      Object.defineProperty(globalThis, 'Audio', {configurable: true, value: class {}});
      try {
        pane.componentDidMount();
      } finally {
        if (oldAudio) Object.defineProperty(globalThis, 'Audio', oldAudio);
        else Reflect.deleteProperty(globalThis, 'Audio');
      }
      if (!pane.progressHandle) throw new Error('Mount did not attach progress');
      return pane.progressHandle;
    }
    const pane = mount(notices);
    expect(terminal.loadAddon).toHaveBeenCalledTimes(1);
    emit({state: 1, value: 35});
    pane.delivery.flush();
    expect(notices).toHaveBeenCalledWith({uid: 'progress-owner', report: {kind: 'normal', value: 35}});
    const next = mock(() => {});
    const replacement = mount(next, pane);
    expect(terminal.loadAddon).toHaveBeenCalledTimes(1);
    expect(replacement).toBe(pane);
    emit({state: 1, value: 37});
    replacement.delivery.flush();
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith({uid: 'progress-owner', report: {kind: 'normal', value: 37}});
    emit({state: 1, value: 48});
    replacement.dispose();
    pane.dispose();
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(unsubscribed).toHaveBeenCalledTimes(1);
    emit({state: 1, value: 40});
    pane.delivery.flush();
    const fresh = mock(() => {});
    const nextSession = mount(fresh);
    nextSession.delivery.flush();
    expect(fresh).not.toHaveBeenCalled();
    emit({state: 1, value: 12});
    nextSession.delivery.flush();
    expect(fresh).toHaveBeenCalledWith({uid: 'progress-owner', report: {kind: 'normal', value: 12}});
    nextSession.dispose();
    expect(notices).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
