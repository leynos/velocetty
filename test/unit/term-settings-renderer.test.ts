/** @file Settings releases hidden WebGL allocations and reevaluates them on return. */
import {expect, mock, test} from 'bun:test';
import {withTermTestHarness} from '../testUtils/term-harness';

type RendererProps = {
  isActiveRootGroup: boolean;
  isSettingsSurfaceActive: boolean;
  webGLRenderer: boolean;
  webGLRendererMaxContexts: number;
};
type RendererTerm = {
  props: RendererProps;
  termRef: HTMLElement;
  termWrapperRef: HTMLElement;
  term: {loadAddon(addon: unknown): void};
  webglAddon: object | null;
  isPaneOccluded(): boolean;
  canUseWebGLRenderer(): boolean;
  ensureCanvasRenderer(): void;
  hasRendererPropsChanged(previous: RendererProps): boolean;
  syncRendererForVisibility(): void;
  detachWebGLRenderer(): void;
};

test('settings transitions release and reacquire a pooled renderer under the normal limit', () =>
  withTermTestHarness(({createTermInstance}) => {
    const term = createTermInstance<RendererTerm>('settings-renderer');
    const wrapper = document.createElement('div');
    wrapper.getBoundingClientRect = () => ({
      width: 800,
      height: 600,
      top: 0,
      bottom: 600,
      left: 0,
      right: 800,
      x: 0,
      y: 0,
      toJSON() {
        return {};
      }
    });
    term.termRef = wrapper;
    term.termWrapperRef = wrapper;
    term.term = {loadAddon: mock(() => {})};
    term.props = {
      isActiveRootGroup: true,
      isSettingsSurfaceActive: false,
      webGLRenderer: true,
      webGLRendererMaxContexts: 2
    };
    term.isPaneOccluded = () => false;
    term.canUseWebGLRenderer = () => true;
    term.ensureCanvasRenderer = () => {};
    try {
      term.syncRendererForVisibility();
      const first = term.webglAddon;
      expect(first).not.toBeNull();
      const beforeSettings = term.props;
      term.props = {...beforeSettings, isSettingsSurfaceActive: true};
      expect(term.hasRendererPropsChanged(beforeSettings)).toBe(true);
      term.syncRendererForVisibility();
      expect(term.webglAddon).toBeNull();
      const beforeReturn = term.props;
      term.props = {...beforeReturn, isSettingsSurfaceActive: false};
      expect(term.hasRendererPropsChanged(beforeReturn)).toBe(true);
      term.syncRendererForVisibility();
      expect(term.webglAddon).not.toBeNull();
      expect(term.webglAddon).not.toBe(first);
      expect(term.hasRendererPropsChanged(term.props)).toBe(false);
    } finally {
      term.detachWebGLRenderer();
    }
  }));
