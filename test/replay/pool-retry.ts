/**
 * @file Observe pending retry cancellation without replacing the application clock.
 * pool-cleanup.ts brackets the mounted component's synchronous unmount with timing
 * marks. Match Chromium TimerRemove events to the retained timer and renderer
 * thread so an expired timer cannot be mistaken for cancellation.
 */
import type {Page} from 'playwright';
import type {Mounted} from './pool-mounted';

type Event = {name?: string; pid?: number; tid?: number; args?: {data?: {timerId?: number}}};

/** For example, reject a cancellation on another thread or after teardown returns. */
export function removedDuringUnmount(events: Event[], timer: number) {
  const start = events.findIndex((event) => event.name === 'pool-unmount-start');
  if (start === -1) return false;
  const {pid, tid} = events[start];
  const thread = events.slice(start + 1).filter((event) => event.pid === pid && event.tid === tid);
  const end = thread.findIndex((event) => event.name === 'pool-unmount-end');
  return (
    end !== -1 &&
    thread.slice(0, end).some((event) => event.name === 'TimerRemove' && event.args?.data?.timerId === timer)
  );
}

/** For example, collect Chromium's own timer removals while closing the last split. */
export async function traceClose(page: Page, close: () => Promise<void>) {
  const session = await page.context().newCDPSession(page);
  const events: Event[] = [];
  session.on('Tracing.dataCollected', ({value}) => {
    for (const event of value) {
      if (['TimerRemove', 'pool-unmount-start', 'pool-unmount-end'].includes(event.name)) events.push(event);
    }
  });
  try {
    await session.send('Tracing.start', {
      categories: 'devtools.timeline,blink.user_timing',
      transferMode: 'ReportEvents'
    });
    try {
      await close();
    } finally {
      const complete = new Promise<void>((resolve) => session.once('Tracing.tracingComplete', () => resolve()));
      await session.send('Tracing.end');
      await complete;
    }
    return events;
  } finally {
    await session.detach();
  }
}

/** For example, mark the synchronous unmount so a subsequent timer removal cannot satisfy the check. */
export function watchUnmount(pane: Mounted) {
  const timer = pane.webglRetryTimer;
  if (timer === null) {
    throw new Error('No pending retry before close');
  }
  const descriptor = Object.getOwnPropertyDescriptor(pane, 'componentWillUnmount');
  const unmount = pane.componentWillUnmount;
  let pendingAtUnmount = false;
  let active = true;
  pane.componentWillUnmount = function () {
    pendingAtUnmount = pane.webglRetryTimer === timer;
    performance.mark('pool-unmount-start');
    try {
      unmount.call(this);
    } finally {
      performance.mark('pool-unmount-end');
    }
  };

  // Restore path: closeAndInspectRetainedPane calls watcher.stop() in finally.
  // Coverage: pool-lifecycle.test.ts checks the unmount watcher restoration.
  function stop() {
    if (!active) return;
    active = false;
    if (descriptor) Object.defineProperty(pane, 'componentWillUnmount', descriptor);
    else Reflect.deleteProperty(pane, 'componentWillUnmount');
  }

  return {
    get evidence() {
      return {pendingAtUnmount, timer};
    },
    stop
  };
}
