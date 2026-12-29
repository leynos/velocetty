/** @file Observe a pending retry during the real teardown driven by pool-cleanup.ts. */
import type {Mounted} from './pool-mounted';

/** For example, observe cancellation of the exact pending timer inside synchronous React teardown. */
export function watchUnmount({pane}: {pane: Mounted}) {
  const timer = pane.webglRetryTimer;
  if (timer === null) throw new Error('No pending retry before close');
  const unmount = pane.componentWillUnmount;
  const previous = Object.getOwnPropertyDescriptor(pane, 'componentWillUnmount');
  const evidence = {pendingAtUnmount: false, cancelledAtUnmount: false};
  pane.componentWillUnmount = () => {
    evidence.pendingAtUnmount = pane.webglRetryTimer === timer;
    const clear = globalThis.clearTimeout;
    // Only intercept the synchronous teardown, forwarding every cancellation.
    globalThis.clearTimeout = (id) => {
      Reflect.apply(clear, globalThis, [id]);
      if (id === timer) evidence.cancelledAtUnmount = true;
    };
    try {
      unmount.call(pane);
    } finally {
      globalThis.clearTimeout = clear;
    }
  };
  return {
    evidence,
    stop: () => {
      if (previous) Object.defineProperty(pane, 'componentWillUnmount', previous);
      else Reflect.deleteProperty(pane, 'componentWillUnmount');
    }
  };
}
