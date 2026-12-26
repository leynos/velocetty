/** @file Component lifecycle and host visibility routing for terminal output. */
import {expect, test} from 'bun:test';
import {withTermTestHarness, type TermTestHarness} from '../testUtils/term-harness';
import {TerminalOutput, type OutputTerminal} from '../../lib/utils/terminal-output';
import {createOutputVisibilityController} from '../../lib/utils/output-visibility-controller';
import type {ProgressAddon} from '@xterm/addon-progress';

const noop = () => {};
const bypass = [
  'setBellSound',
  'initializeTerminal',
  'setupTerminalEventListeners',
  'setupWindowEventListeners',
  'finalizeTerminalMount',
  'handleClearedStateChange',
  'handleBellSoundUpdate',
  'handleSearchBoxUpdate',
  'handleTerminalOptionsUpdate',
  'handlePaddingUpdate',
  'handleResizeUpdate',
  'handleActiveRootGroupChange',
  'maybeReportRuntimeMetrics',
  'detachWebGLRenderer',
  'clearRendererRetryTimer',
  'stopFrameTimingLoop'
] as const;
type VisibilityProps = {
  isSettingsSurfaceActive?: boolean;
  outputVisibilityController?: import('../../lib/utils/output-visibility-controller').OutputVisibilityController;
  isActiveRootGroup: boolean;
  output: TerminalOutput;
  term: OutputTerminal;
  modifierKeys: object;
  colors: object;
};
type VisibilityTerm = Record<(typeof bypass)[number], (...args: unknown[]) => void> & {
  props: VisibilityProps;
  termRef: HTMLElement;
  hasRendererPropsChanged: () => boolean;
  syncOutputVisibility: () => void;
  componentDidMount: () => void;
  componentDidUpdate: (previous: VisibilityProps) => void;
  componentWillUnmount: () => void;
};

function createVisibilitySource() {
  let hidden = false;
  let subscriber: (() => void) | undefined;
  let unsubscribed = false;
  return {
    source: {
      isDocumentHidden: () => hidden,
      subscribe(listener: () => void) {
        subscriber = listener;
        return () => {
          subscriber = undefined;
          unsubscribed = true;
        };
      }
    },
    setHidden(value: boolean) {
      hidden = value;
    },
    notify() {
      subscriber?.();
    },
    subscriber: () => subscriber,
    unsubscribed: () => unsubscribed
  };
}
function createVisibilityInstance(harness: TermTestHarness, output: TerminalOutput) {
  const terminal: OutputTerminal & {loadAddon: (addon: ProgressAddon) => void} = {
    rows: 24,
    write(_data, done) {
      done();
    },
    refresh: noop,
    onRender: () => ({dispose: noop}),
    // This visibility fixture bypasses parser setup, so supply the addon event
    // that xterm normally installs during loadAddon.
    loadAddon(addon) {
      Object.assign(addon, {onChange: () => ({dispose: noop})});
    }
  };
  const instance = harness.createTermInstance<VisibilityTerm>('visibility-session');
  for (const method of bypass) instance[method] = noop;
  instance.hasRendererPropsChanged = () => false;
  instance.props = {...instance.props, output, term: terminal, isActiveRootGroup: true, modifierKeys: {}, colors: {}};
  instance.termRef = document.createElement('div');
  expect(() => instance.syncOutputVisibility()).not.toThrow();
  return instance;
}
function createVisibilityFixture(harness: TermTestHarness) {
  const output = new TerminalOutput();
  const instance = createVisibilityInstance(harness, output);
  const visibility = createVisibilitySource();
  instance.props.outputVisibilityController = createOutputVisibilityController({
    requestRestore: (uid, token) => harness.transportMock.emit('session output restore', {uid, token}),
    source: visibility.source
  });
  return {output, instance, ...visibility, transport: harness.transportMock};
}
type VisibilityFixture = ReturnType<typeof createVisibilityFixture>;

function checkDocumentRestore(f: VisibilityFixture) {
  f.instance.componentDidMount();
  f.transport.emit.mockClear();
  f.setHidden(true);
  f.notify();
  expect(f.instance.termRef.style.opacity).toBe('0');
  expect(f.transport.emit).not.toHaveBeenCalled();
  f.setHidden(false);
  f.notify();
  expect(f.transport.emit).toHaveBeenLastCalledWith('session output restore', {uid: 'visibility-session', token: 1});
  f.notify();
  expect(f.transport.emit).toHaveBeenCalledTimes(1);
  f.instance.componentDidUpdate(f.instance.props);
  expect(f.transport.emit).toHaveBeenCalledTimes(1);
}
function updateVisibilityProps(instance: VisibilityTerm, update: Partial<VisibilityProps>) {
  const previous = instance.props;
  instance.props = {...previous, ...update};
  instance.componentDidUpdate(previous);
}
function checkTabAndSettingsRestore(f: VisibilityFixture) {
  updateVisibilityProps(f.instance, {isActiveRootGroup: false});
  updateVisibilityProps(f.instance, {isActiveRootGroup: true});
  expect(f.transport.emit).toHaveBeenLastCalledWith('session output restore', {uid: 'visibility-session', token: 2});
  updateVisibilityProps(f.instance, {isSettingsSurfaceActive: true});
  expect(f.instance.termRef.style.opacity).toBe('0');
  updateVisibilityProps(f.instance, {isSettingsSurfaceActive: false});
  expect(f.transport.emit).toHaveBeenLastCalledWith('session output restore', {uid: 'visibility-session', token: 3});
}
function checkUnmount(f: VisibilityFixture) {
  const lateCallback = f.subscriber();
  if (!lateCallback) throw new Error('Expected a visibility subscription');
  f.setHidden(true);
  lateCallback();
  f.instance.componentWillUnmount();
  expect(f.unsubscribed()).toBe(true);
  f.transport.emit.mockClear();
  f.setHidden(false);
  lateCallback();
  expect(f.transport.emit).not.toHaveBeenCalled();
}

test('document and tab visibility drive restore requests through the actual component lifecycle', () =>
  withTermTestHarness((harness) => {
    const audio = Object.getOwnPropertyDescriptor(globalThis, 'Audio');
    Object.defineProperty(globalThis, 'Audio', {configurable: true, value: class {}});
    const f = createVisibilityFixture(harness);
    try {
      checkDocumentRestore(f);
      checkTabAndSettingsRestore(f);
      checkUnmount(f);
    } finally {
      f.output.close();
      if (audio) Object.defineProperty(globalThis, 'Audio', audio);
      else Reflect.deleteProperty(globalThis, 'Audio');
    }
  }));
