/** @file Check that ineligible panes keep DOM rendering through the real Term gate. */
import {expect, mock, spyOn, test} from 'bun:test';
import {asRendererUid} from '@shared/types/common';
import {getWebGLContextPool} from '../../lib/utils/webgl-renderer-pool';
import {createTermTestHarness} from '../testUtils/term-harness';

for (const scenario of [
  {name: 'disabled WebGL', enabled: false, alpha: 1, warning: false},
  {name: 'transparent background', enabled: true, alpha: 0.6, warning: true},
  {name: 'unsupported WebGL2', enabled: true, alpha: 1, warning: true}
]) {
  test.serial(`${scenario.name} uses DOM without claiming a pool slot`, async () => {
    const harness = await createTermTestHarness(`dom-${scenario.name}`, scenario.alpha);
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    const hitTest = spyOn(document, 'elementFromPoint').mockReturnValue(null);
    // SAFETY: the production availability probe only checks for a non-null context.
    const canvas = spyOn(globalThis.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      scenario.name === 'unsupported WebGL2' ? null : ({} as never)
    );
    try {
      const pane = harness.createTermInstance(`dom-${scenario.name}`);
      Object.assign(pane.props, {
        webGLRenderer: scenario.enabled,
        webGLRendererMaxContexts: 1,
        disableLigatures: true,
        backgroundColor: scenario.alpha < 1 ? 'rgba(0,0,0,0.6)' : '#000000',
        isActiveRootGroup: true,
        isSettingsSurfaceActive: false
      });
      const wrapper = document.createElement('div');
      wrapper.getBoundingClientRect = () => new globalThis.window.DOMRect(0, 0, 400, 200);
      Object.assign(pane, {
        termRef: document.createElement('div'),
        termWrapperRef: wrapper,
        term: {loadAddon: mock(() => {})}
      });
      pane.syncRendererForVisibility();
      expect(pane.webglAddon).toBeNull();
      expect(pane.ligaturesAddon).toBeNull();
      expect(harness.Term.rendererTypes[asRendererUid(pane.props.uid)]).toBe('DOM');
      expect(getWebGLContextPool().has(pane.props.uid)).toBe(false);
      expect(harness.transportMock.emit).toHaveBeenCalledWith('info renderer', {
        uid: pane.props.uid,
        type: 'DOM',
        reason: undefined
      });
      if (scenario.warning) {
        pane.syncRendererForVisibility();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0]?.[0])).toContain('Falling back to DOM-based rendering');
      } else expect(warn).not.toHaveBeenCalled();
    } finally {
      canvas.mockRestore();
      hitTest.mockRestore();
      warn.mockRestore();
      harness.cleanup();
    }
  });
}
