/**
 * @file Observe pending retry cancellation without replacing the application clock.
 * pool-cleanup.ts brackets the mounted component's synchronous unmount with timing
 * marks. Match Chromium TimerRemove events to the retained timer and renderer
 * thread so an expired timer cannot be mistaken for cancellation.
 */
import type {Page} from 'playwright';
import type {Mounted} from './pool-mounted';
import {installPaneInstrumentation} from './pool-instrumentation';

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
export function watchUnmount({pane}: {pane: Mounted}) {
  const instrumentation = installPaneInstrumentation([pane], {request: {kind: 'unmount', uid: pane.props.uid}});
  const timer = instrumentation.read().timer;
  if (timer === null) {
    instrumentation.stop();
    throw new Error('No pending retry before close');
  }
  return {
    get evidence() {
      return {pendingAtUnmount: instrumentation.read().pendingAtUnmount, timer};
    },
    stop: instrumentation.stop
  };
}
