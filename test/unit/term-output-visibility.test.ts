/** @file Component lifecycle and host visibility routing for terminal output. */
import {expect, test, spyOn} from 'bun:test';
import {withTermTestHarness} from '../testUtils/term-harness';
import {TerminalOutput, type OutputTerminal} from '../../lib/utils/terminal-output';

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

test('document and tab visibility drive restore requests through the actual component lifecycle', () =>
  withTermTestHarness(({createTermInstance, transportMock}) => {
    const audio = Object.getOwnPropertyDescriptor(globalThis, 'Audio');
    Object.defineProperty(globalThis, 'Audio', {configurable: true, value: class {}});
    const output = new TerminalOutput();
    const terminal: OutputTerminal = {
      rows: 24,
      write(_data, done) {
        done();
      },
      refresh() {},
      onRender() {
        return {dispose() {}};
      }
    };
    const instance = createTermInstance<VisibilityTerm>('visibility-session');
    for (const method of bypass) instance[method] = noop;
    instance.hasRendererPropsChanged = () => false;
    instance.props = {...instance.props, output, term: terminal, isActiveRootGroup: true, modifierKeys: {}, colors: {}};
    instance.termRef = document.createElement('div');
    Object.defineProperty(document, 'hidden', {configurable: true, value: false});
    const remove = spyOn(document, 'removeEventListener');
    try {
      instance.componentDidMount();
      transportMock.emit.mockClear();
      Object.defineProperty(document, 'hidden', {configurable: true, value: true});
      document.dispatchEvent(new Event('visibilitychange'));
      expect(instance.termRef.style.opacity).toBe('0');
      expect(transportMock.emit).not.toHaveBeenCalled();
      Object.defineProperty(document, 'hidden', {configurable: true, value: false});
      document.dispatchEvent(new Event('visibilitychange'));
      expect(transportMock.emit).toHaveBeenLastCalledWith('session output restore', {
        uid: 'visibility-session',
        token: 1
      });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(transportMock.emit).toHaveBeenCalledTimes(1);
      instance.componentDidUpdate(instance.props);
      expect(transportMock.emit).toHaveBeenCalledTimes(1);
      let previous = instance.props;
      instance.props = {...previous, isActiveRootGroup: false};
      instance.componentDidUpdate(previous);
      previous = instance.props;
      instance.props = {...previous, isActiveRootGroup: true};
      instance.componentDidUpdate(previous);
      expect(transportMock.emit).toHaveBeenLastCalledWith('session output restore', {
        uid: 'visibility-session',
        token: 2
      });
      instance.componentWillUnmount();
      expect(remove).toHaveBeenCalledWith('visibilitychange', instance.syncOutputVisibility);
      transportMock.emit.mockClear();
      document.dispatchEvent(new Event('visibilitychange'));
      expect(transportMock.emit).not.toHaveBeenCalled();
    } finally {
      output.close();
      if (audio) Object.defineProperty(globalThis, 'Audio', audio);
      else Reflect.deleteProperty(globalThis, 'Audio');
    }
  }));
