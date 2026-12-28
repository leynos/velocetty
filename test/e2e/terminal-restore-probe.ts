/**
 * @file Capture parser, input and visible-frame state for terminal restore E2E cases.
 * Its `capture.install` path supplies a restore-specific stall hook to the
 * shared observer, allowing tests to hold and release expiry or parser work.
 * The re-exported installer remains available without those stall controls.
 */
import type {Page} from 'playwright';
import {
  installTerminalObserver as installObserver,
  type MountedPane,
  type RestoreCapture
} from '../testUtils/terminal-observer';

/** Call this shared observer directly when a restore-specific stall is not needed. */
export {installTerminalObserver} from '../testUtils/terminal-observer';

interface RestoreProbe {
  install(page: Page): Promise<void>;
  isExpiryPending(page: Page): Promise<boolean>;
  isStalled(page: Page): Promise<boolean>;
  isActive(page: Page): Promise<boolean>;
  release(page: Page): Promise<void>;
  samples(page: Page): Promise<number[]>;
  inputCount(page: Page): Promise<number>;
  opacity(page: Page): Promise<string>;
  latestCounter(page: Page): Promise<number>;
  hasLine(page: Page, expected: 'RESTORE-END' | 'KEY-OK'): Promise<boolean>;
}

function installStall({presentation, terminal}: MountedPane, state: RestoreCapture) {
  // Hold only this pane's next restore expiry. A slow CI host must not turn
  // the no-sweep scenario into the separately tested timeout scenario.
  const schedule = presentation.schedule;
  presentation.schedule = () => {
    presentation.schedule = schedule;
    state.expiryPending = true;
    return () => {
      state.expiryPending = false;
    };
  };
  terminal.onData(() => {
    state.inputCount += 1;
  });
  terminal.parser.registerOscHandler(
    316,
    () =>
      new Promise<boolean>((resolve) => {
        state.stalled = true;
        state.release = () => resolve(true);
      })
  );
}

async function readState(page: Page) {
  return page.evaluate(() => {
    const state = globalThis.__velocettyRestoreCapture;
    if (!state) throw new Error('Restore probe is not installed.');
    state.syncSurface();
    const surface = state.terminal.element?.parentElement;
    return {
      expiryPending: state.expiryPending,
      stalled: state.stalled,
      active: Boolean(surface?.closest('.term_active')),
      opacity: surface?.style.opacity ?? '',
      inputCount: state.inputCount
    };
  });
}

function hasSentinel(sentinel: string): boolean {
  const state = globalThis.__velocettyRestoreCapture;
  if (!state) throw new Error('Restore probe is not installed.');
  const active = state.terminal.buffer.active;
  for (let index = active.length - 1; index >= 0; index -= 1) {
    if (active.getLine(index)?.translateToString(true).trim() === sentinel) return true;
  }
  return false;
}

export const capture = {
  install: (page: Page) => installObserver(page, installStall),
  isExpiryPending: async (page: Page) => {
    const {expiryPending} = await readState(page);
    return expiryPending;
  },
  isStalled: async (page: Page) => {
    const {stalled} = await readState(page);
    return stalled;
  },
  isActive: async (page: Page) => {
    const {active} = await readState(page);
    return active;
  },
  release: (page: Page) =>
    page.evaluate(() => {
      const release = globalThis.__velocettyRestoreCapture?.release;
      if (!release) throw new Error('No parser stall to release.');
      release();
    }),
  samples: (page: Page) => page.evaluate(() => globalThis.__velocettyRestoreCapture?.samples ?? []),
  inputCount: async (page: Page) => {
    const {inputCount} = await readState(page);
    return inputCount;
  },
  opacity: async (page: Page) => {
    const {opacity} = await readState(page);
    return opacity;
  },
  latestCounter: (page: Page) => page.evaluate(() => globalThis.__velocettyRestoreCapture?.readCounter() ?? -1),
  hasLine: (page: Page, expected: 'RESTORE-END' | 'KEY-OK') => page.evaluate(hasSentinel, expected)
} satisfies RestoreProbe;

export const waitForCondition = async (condition: () => Promise<boolean>, timeout: number, message: string) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(message);
};
