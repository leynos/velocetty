/** @file Guard terminal mount and session removal progress wiring. */
import {expect, mock, test} from 'bun:test';
import type {IProgressState} from '@xterm/addon-progress';
import {registerModuleMock} from '../testUtils/mock-module';
import {withTermTestHarness} from '../testUtils/term-harness';

test('Term mount forwards OSC progress with the owning session uid', () => {
  let emit: ((state: IProgressState) => void) | undefined;
  registerModuleMock('@xterm/addon-progress', () => ({
    ProgressAddon: class {
      listener: ((state: IProgressState) => void) | undefined;
      activate() {}
      onChange(listener: (state: IProgressState) => void) {
        this.listener = listener;
        emit = listener;
        return {
          dispose: () => {
            this.listener = undefined;
          }
        };
      }
      dispose() {
        this.listener = undefined;
      }
    }
  }));
  return withTermTestHarness(({createTermInstance}) => {
    const pane = createTermInstance('progress-owner');
    const notices = mock(() => {});
    Object.assign(pane.props, {colors: {}, modifierKeys: {}, onProgress: notices});
    const terminal = {loadAddon: mock(() => {})};
    Object.assign(pane.props, {term: terminal});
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
    expect(terminal.loadAddon).toHaveBeenCalledTimes(1);
    emit?.({state: 1, value: 35});
    pane.progressHandle?.delivery.flush();
    expect(notices).toHaveBeenCalledWith({uid: 'progress-owner', report: {kind: 'normal', value: 35}});
    pane.progressHandle?.dispose();
    emit?.({state: 1, value: 40});
    expect(notices).toHaveBeenCalledTimes(1);
  });
});
