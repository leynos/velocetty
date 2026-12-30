/**
 * @file Prepare a terminal probe after the disposable writer handshake.
 * The PTY command adapter uses this sequence to wait for writer readiness,
 * settle terminal geometry and then install the browser probe.
 */
import type {Page} from 'playwright';
import {installProbe} from './probe';
import {establishHandshake} from './pty-handshake';
import {waitForFit} from './pty-fit';
import type {PtyFiles} from './pty-files';
import type {PtyTimeouts, PtyWaitPorts} from './pty-options';

type PtySessionSteps = Readonly<{
  installProbe: typeof installProbe;
  waitForFit: typeof waitForFit;
}>;
const ptySessionSteps: PtySessionSteps = {installProbe, waitForFit};

/** Example: preparePtySession({page, home, size, io, waits, timeouts}) returns probe cleanup. */
export async function preparePtySession(
  {
    page,
    home,
    size,
    io,
    waits,
    timeouts
  }: Readonly<{
    page: Page;
    home: string;
    size: {columns: number; rows: number} | null;
    io: PtyFiles;
    waits: PtyWaitPorts;
    timeouts: PtyTimeouts;
  }>,
  steps: PtySessionSteps = ptySessionSteps
) {
  await establishHandshake({page, home, io, waits, timeouts});
  // Natural layout must settle first; the probe then reapplies the fixture size.
  await steps.waitForFit(page, timeouts.fitDebounceMs);
  return steps.installProbe(page, {size, clock: {kind: 'performance'}});
}
