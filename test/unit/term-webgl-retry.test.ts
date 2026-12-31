/** @file Exercise real Term eviction and recovery across long periods of pool pressure. */
import {expect, jest, mock, spyOn, test} from 'bun:test';
import {withTermTestHarness, type TermTestHarness} from '../testUtils/term-harness';

const frameCallbacks = new Map<number, FrameRequestCallback>();

function mounted({createTermInstance}: TermTestHarness, uid: string) {
  const pane = createTermInstance(uid);
  Object.assign(pane.props, {
    webGLRenderer: true,
    webGLRendererMaxContexts: 1,
    disableLigatures: true,
    isActiveRootGroup: true,
    isSettingsSurfaceActive: false
  });
  const loadAddon = mock(() => {});
  const wrapper = document.createElement('div');
  wrapper.getBoundingClientRect = () => new globalThis.window.DOMRect(0, 0, 400, 200);
  Object.assign(pane, {term: {loadAddon}, termRef: document.createElement('div'), termWrapperRef: wrapper});
  let unmounted = false;
  return {
    pane,
    loadAddon,
    unmount() {
      if (unmounted) return;
      unmounted = true;
      pane.componentWillUnmount();
    },
    flush() {
      const frame = pane.visibilityFrame;
      if (frame === null) return;
      const callback = frameCallbacks.get(frame);
      frameCallbacks.delete(frame);
      callback?.(performance.now());
    }
  };
}

type Pane = ReturnType<typeof mounted>;

function withPanes(check: (first: Pane, second: Pane, transport: TermTestHarness['transportMock']) => void) {
  return withTermTestHarness((harness) => {
    jest.useFakeTimers({now: 10_000});
    const previousFrame = globalThis.requestAnimationFrame;
    const previousCancel = globalThis.cancelAnimationFrame;
    let nextFrame = 0;
    globalThis.requestAnimationFrame = (callback) => {
      nextFrame += 1;
      frameCallbacks.set(nextFrame, callback);
      return nextFrame;
    };
    globalThis.cancelAnimationFrame = (frame) => {
      frameCallbacks.delete(frame);
    };
    // SAFETY: the production availability check only checks for a non-null WebGL2 context.
    const context = spyOn(globalThis.window.HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => ({}) as never
    );
    const hitTest = spyOn(document, 'elementFromPoint').mockReturnValue(null);
    const first = mounted(harness, 'first');
    const second = mounted(harness, 'second');
    try {
      first.pane.syncRendererForVisibility();
      second.pane.syncRendererForVisibility();
      expect(first.pane.webglAddon).toBeNull();
      expect(first.pane.webglRetryTimer).not.toBeNull();
      expect(second.pane.webglAddon).not.toBeNull();
      check(first, second, harness.transportMock);
    } finally {
      first.unmount();
      second.unmount();
      context.mockRestore();
      hitTest.mockRestore();
      frameCallbacks.clear();
      Object.defineProperty(globalThis, 'requestAnimationFrame', {configurable: true, value: previousFrame});
      Object.defineProperty(globalThis, 'cancelAnimationFrame', {configurable: true, value: previousCancel});
      jest.useRealTimers();
    }
  });
}

test.serial('capacity retries report one deferred wait and a release wake', () =>
  withPanes((first, second, transport) => {
    const info = spyOn(console, 'info').mockImplementation(() => {});
    try {
      jest.advanceTimersByTime(500);
      first.pane.syncRendererForVisibility();
      first.pane.syncRendererForVisibility();
      expect(info).toHaveBeenCalledTimes(1);
      expect(info).toHaveBeenCalledWith('webgl-retry-deferred', {
        paneId: 'first',
        size: 1,
        maxContexts: 1
      });
      expect(transport.emit).toHaveBeenCalledWith('info renderer', {
        uid: 'first',
        type: 'DOM',
        runtimeMetrics: expect.objectContaining({deferredWebGLRetries: 1})
      });
      second.pane.detachWebGLRenderer();
      expect(info).toHaveBeenCalledWith('webgl-retry-woken', {paneId: 'first', reason: 'release'});
      first.flush();
      expect(first.pane.webglAddon).not.toBeNull();
    } finally {
      info.mockRestore();
    }
  })
);

test.serial('a visible evictee remains on DOM until capacity returns, even past the failure decay', () =>
  withPanes((first, second) => {
    const owner = second.pane.webglAddon;
    for (let cycle = 0; cycle < 40; cycle++) {
      jest.advanceTimersByTime(500);
      first.flush();
      second.flush();
      expect(first.pane.webglAddon).toBeNull();
      expect(first.pane.webglRetryTimer).toBeNull();
      expect(second.pane.webglAddon).toBe(owner);
      first.pane.syncRendererForVisibility();
      second.pane.syncRendererForVisibility();
    }
    expect(first.loadAddon).toHaveBeenCalledTimes(1);
    expect(second.loadAddon).toHaveBeenCalledTimes(1);
    Object.assign(second.pane.props, {isActiveRootGroup: false});
    second.pane.syncRendererForVisibility();
    first.flush();
    expect(second.pane.webglAddon).toBeNull();
    expect(first.pane.webglAddon).not.toBeNull();
    expect(first.loadAddon).toHaveBeenCalledTimes(2);
    expect(first.pane.webglRetryTimer).toBeNull();
  })
);

test.serial('freeing the slot before the deadline does not bypass the eviction cooldown', () =>
  withPanes((first, second) => {
    second.pane.detachWebGLRenderer();
    jest.advanceTimersByTime(499);
    first.flush();
    expect(first.pane.webglAddon).toBeNull();
    jest.advanceTimersByTime(1);
    expect(first.pane.webglAddon).not.toBeNull();
    expect(first.pane.webglFailureCount).toBe(0);
    expect(first.pane.webglRetryTimer).toBeNull();
  })
);

test.serial('a queued retry rechecks capacity when an explicit owner wins the released slot', () =>
  withPanes((first, second) => {
    jest.advanceTimersByTime(500);
    second.pane.detachWebGLRenderer();
    second.pane.syncRendererForVisibility();
    const owner = second.pane.webglAddon;
    first.flush();
    expect(first.pane.webglAddon).toBeNull();
    expect(first.pane.webglRetryTimer).toBeNull();
    expect(second.pane.webglAddon).toBe(owner);
    second.pane.detachWebGLRenderer();
    first.flush();
    expect(first.pane.webglAddon).not.toBeNull();
  })
);

test.serial('context loss releases a slot and retries only when eligible capacity returns', () =>
  withPanes((first, second) => {
    jest.advanceTimersByTime(500);
    second.pane.onWebGLContextLoss();
    second.flush();
    first.flush();
    const owner = first.pane.webglAddon;
    expect(owner).not.toBeNull();
    expect(second.pane.webglAddon).toBeNull();
    jest.advanceTimersByTime(500);
    expect(second.pane.webglRetryTimer).toBeNull();
    expect(first.pane.webglAddon).toBe(owner);
    first.pane.detachWebGLRenderer();
    second.flush();
    expect(second.pane.webglAddon).not.toBeNull();
    expect(second.pane.webglFailureCount).toBe(0);
  })
);

for (const elapsed of [250, 1000]) {
  test.serial(`unmount cancels a fallback after ${elapsed} ms without reviving it on a release`, () =>
    withPanes((first, second) => {
      jest.advanceTimersByTime(elapsed);
      first.unmount();
      second.pane.detachWebGLRenderer();
      jest.advanceTimersByTime(20_000);
      expect(first.pane.visibilityFrame).toBeNull();
      expect(first.pane.webglRetryTimer).toBeNull();
      expect(first.loadAddon).toHaveBeenCalledTimes(1);
      expect(first.pane.webglAddon).toBeNull();
    })
  );
}

test.serial('hiding a waiting pane cancels its subscription and reveal can request a slot again', () =>
  withPanes((first, second) => {
    jest.advanceTimersByTime(500);
    Object.assign(first.pane.props, {isActiveRootGroup: false});
    first.pane.syncRendererForVisibility();
    second.pane.detachWebGLRenderer();
    expect(first.pane.visibilityFrame).toBeNull();
    expect(first.pane.webglRetryTimer).toBeNull();
    Object.assign(first.pane.props, {isActiveRootGroup: true});
    first.pane.syncRendererForVisibility();
    expect(first.pane.webglAddon).not.toBeNull();
  })
);
