/** @file Tests deterministic branches in shared Electron E2E helper utilities. */
import fs from 'node:fs/promises';
import path from 'node:path';

import {expect, test} from 'bun:test';
import type {ConsoleMessage} from 'playwright';

import {removeDirectoryWithRetry} from '../e2e/cleanup-retry';
import {
  createIsolatedE2EEnvironment,
  extractRendererErrorMessage,
  isNonCriticalRendererError,
  readActiveTerminalBuffer,
  resolveLaunchConfig,
  startRendererConsoleMonitor,
  waitForRendererReady,
  withTimeout
} from '../e2e/electron-e2e-helpers';

interface MockRemoveOptions {
  failCount?: number;
  errorCode?: string;
  errorMessage?: string;
}

type RetryOptions = {
  maxAttempts: number;
  baseDelayMs: number;
  isWindows: boolean;
  removeDirectory?: (directory: string) => Promise<void>;
  sleepFn?: (ms: number) => Promise<void>;
};

const createMockRemove = (options: MockRemoveOptions = {}) => {
  const {failCount = 0, errorCode = 'EBUSY', errorMessage = 'busy'} = options;
  let attempt = 0;

  return {
    removeDirectory: async () => {
      attempt += 1;
      if (attempt <= failCount) {
        throw Object.assign(new Error(errorMessage), {code: errorCode});
      }
    },
    getAttempts: () => attempt
  };
};

const createDelayTracker = () => {
  const delays: number[] = [];

  return {
    sleepFn: async (ms: number) => {
      delays.push(ms);
    },
    getDelays: () => delays
  };
};

const createRetryOptions = (overrides: Partial<RetryOptions> = {}): RetryOptions => {
  return {
    maxAttempts: 4,
    baseDelayMs: 5,
    isWindows: true,
    ...overrides
  };
};

const baseDir = '/tmp/velocetty/test/e2e';

test('withTimeout() resolves completed work before the deadline', async () => {
  await expect(withTimeout(Promise.resolve('ok'), 50)).resolves.toBe('ok');
});

test('withTimeout() rejects when work exceeds the timeout budget', async () => {
  const pendingPromise = new Promise<void>(() => {});
  await expect(withTimeout(pendingPromise, 1)).rejects.toThrow('Timed out after 1ms');
});

test('withTimeout() forwards promise rejections before timeout elapses', async () => {
  const failure = new Error('boom');
  await expect(withTimeout(Promise.reject(failure), 50)).rejects.toThrow('boom');
});

test('resolveLaunchConfig() returns Linux defaults without sandbox flags', () => {
  expect(
    resolveLaunchConfig({
      platform: 'linux',
      ci: 'false',
      electronDisableSandbox: '0',
      baseDir
    })
  ).toEqual({
    pathToBinary: path.join(baseDir, '../../dist/linux-unpacked/hyper'),
    launchArgs: []
  });
});

test.each([
  {ci: 'true'},
  {ci: 'false', electronDisableSandbox: '1'}
] as const)('resolveLaunchConfig() adds Linux sandbox flags in trigger mode %#', (overrides) => {
  expect(
    resolveLaunchConfig({
      platform: 'linux',
      baseDir,
      ...overrides
    }).launchArgs
  ).toEqual(['--no-sandbox', '--disable-setuid-sandbox']);
});

test.each([
  ['darwin', 'arm64', '../../dist/mac-arm64/Hyper.app/Contents/MacOS/Hyper'],
  ['darwin', 'x64', '../../dist/mac/Hyper.app/Contents/MacOS/Hyper'],
  ['win32', 'arm64', '../../dist/win-arm64-unpacked/Hyper.exe'],
  ['win32', 'x64', '../../dist/win-unpacked/Hyper.exe']
] as const)('resolveLaunchConfig() returns packaged paths for %s %s', (platform, arch, relativeBinaryPath) => {
  expect(
    resolveLaunchConfig({
      platform,
      arch,
      baseDir
    }).pathToBinary
  ).toBe(path.join(baseDir, relativeBinaryPath));
});

test('resolveLaunchConfig() rejects unsupported platforms', () => {
  expect(() =>
    resolveLaunchConfig({
      platform: 'freebsd',
      baseDir
    })
  ).toThrow('Path to the built binary needs to be defined for this platform');
});

test.each([500, 20_000])('waitForRendererReady() gives the first mounted terminal locator %i ms', async (timeout) => {
  const calls: unknown[] = [];
  const mockPage = {
    locator(selector: string) {
      calls.push(selector);
      return {
        first: () => ({
          waitFor: (options: unknown) => {
            calls.push(options);
            return Promise.resolve();
          }
        })
      };
    }
  };
  await waitForRendererReady(mockPage, timeout);
  expect(calls).toEqual(['#mount :is(.xterm, .term_term, .tabs_list)', {state: 'attached', timeout}]);
});

test('waitForRendererReady() propagates a failed navigation wait', async () => {
  const failure = new Error('page closed during navigation');
  const mockPage = {locator: () => ({first: () => ({waitFor: () => Promise.reject(failure)})})};
  await expect(waitForRendererReady(mockPage, 500)).rejects.toBe(failure);
});

test('startRendererConsoleMonitor() captures only critical renderer errors', () => {
  // Taken from Playwright's own type rather than respelled: the monitor accepts
  // `Pick<ConsoleMessage, 'type' | 'text'>`, and `ConsoleMessage['type']` is
  // itself the method, so writing `() => ConsoleMessage['type']` would declare a
  // function returning a function.
  type ConsoleListener = (message: Pick<ConsoleMessage, 'type' | 'text'>) => void;
  const listeners: ConsoleListener[] = [];
  const mockPage = {
    on: (_event: string, listener: ConsoleListener) => {
      listeners.push(listener);
    },
    off: (_event: string, listener: ConsoleListener) => {
      const listenerIndex = listeners.indexOf(listener);
      if (listenerIndex !== -1) {
        listeners.splice(listenerIndex, 1);
      }
    }
  };

  const monitor = startRendererConsoleMonitor(mockPage);
  const listener = listeners.at(0);
  if (!listener) {
    throw new Error('Expected startRendererConsoleMonitor() to register a listener');
  }

  listener({
    type: () => 'error',
    text: () => 'DevTools failed to load source map'
  });
  listener({
    type: () => 'warning',
    text: () => 'warning message'
  });
  listener({
    type: () => 'error',
    text: () => 'Unhandled renderer crash'
  });

  expect(monitor.criticalErrors).toEqual(['Unhandled renderer crash']);
  monitor.stop();
  expect(listeners).toHaveLength(0);
});

test('isNonCriticalRendererError() matches known allowlisted errors', () => {
  expect(isNonCriticalRendererError('DevTools failed to load source map')).toBe(true);
  expect(isNonCriticalRendererError('Unhandled renderer crash')).toBe(false);
});

test('extractRendererErrorMessage() strips e2e prefix and source metadata', () => {
  expect(extractRendererErrorMessage('[e2e][renderer-error] /path/to/file.js:42 Unhandled renderer crash')).toBe(
    'Unhandled renderer crash'
  );
  expect(extractRendererErrorMessage('Plain renderer error')).toBe('Plain renderer error');
});

test('readActiveTerminalBuffer() passes default line limit to page evaluation', async () => {
  let capturedLineLimit = 0;
  const mockPage = {
    evaluate: (_pageFunction: unknown, lineLimit: number) => {
      capturedLineLimit = lineLimit;
      return Promise.resolve(['line one']);
    }
  };

  await expect(readActiveTerminalBuffer(mockPage)).resolves.toEqual(['line one']);
  expect(capturedLineLimit).toBe(40);
});

test('readActiveTerminalBuffer() surfaces clear failures when renderer document is unavailable', async () => {
  const mockPage = {
    evaluate: (pageFunction: (lineLimit: number) => string[], lineLimit: number) =>
      Promise.resolve().then(() => pageFunction(lineLimit))
  };

  await expect(readActiveTerminalBuffer(mockPage)).rejects.toThrow(
    '[e2e] unable to read active terminal buffer: renderer document is unavailable'
  );
});

test('removeDirectoryWithRetry() retries transient Windows cleanup errors', async () => {
  const {removeDirectory, getAttempts} = createMockRemove({failCount: 2});
  const {sleepFn, getDelays} = createDelayTracker();

  await expect(
    removeDirectoryWithRetry('/tmp/unused', {
      ...createRetryOptions(),
      removeDirectory,
      sleepFn
    })
  ).resolves.toBeUndefined();

  expect(getAttempts()).toBe(3);
  expect(getDelays()).toEqual([5, 10]);
});

test('removeDirectoryWithRetry() does not retry non-retriable cleanup errors', async () => {
  const {removeDirectory, getAttempts} = createMockRemove({
    failCount: Number.POSITIVE_INFINITY,
    errorCode: 'EINVAL',
    errorMessage: 'invalid path'
  });

  await expect(
    removeDirectoryWithRetry('/tmp/unused', {
      ...createRetryOptions(),
      removeDirectory,
      sleepFn: async () => {}
    })
  ).rejects.toThrow('invalid path');

  expect(getAttempts()).toBe(1);
});

test('removeDirectoryWithRetry() does not retry retriable cleanup errors on non-Windows platforms', async () => {
  const {removeDirectory, getAttempts} = createMockRemove({failCount: Number.POSITIVE_INFINITY});

  await expect(
    removeDirectoryWithRetry('/tmp/unused', {
      ...createRetryOptions({isWindows: false}),
      removeDirectory,
      sleepFn: async () => {}
    })
  ).rejects.toThrow('busy');

  expect(getAttempts()).toBe(1);
});

test('removeDirectoryWithRetry() respects maxAttempts=1 for retriable cleanup errors', async () => {
  const {removeDirectory, getAttempts} = createMockRemove({failCount: Number.POSITIVE_INFINITY});

  let sleepCalls = 0;
  await expect(
    removeDirectoryWithRetry('/tmp/unused', {
      ...createRetryOptions({maxAttempts: 1}),
      removeDirectory,
      sleepFn: async () => {
        sleepCalls += 1;
      }
    })
  ).rejects.toThrow('busy');

  expect(getAttempts()).toBe(1);
  expect(sleepCalls).toBe(0);
});

test('removeDirectoryWithRetry() retries until maxAttempts and then throws the final error', async () => {
  const {removeDirectory, getAttempts} = createMockRemove({failCount: Number.POSITIVE_INFINITY});
  const {sleepFn, getDelays} = createDelayTracker();

  await expect(
    removeDirectoryWithRetry('/tmp/unused', {
      ...createRetryOptions({maxAttempts: 4}),
      removeDirectory,
      sleepFn
    })
  ).rejects.toThrow('busy');

  expect(getAttempts()).toBe(4);
  expect(getDelays()).toEqual([5, 10, 20]);
});

test('removeDirectoryWithRetry() rejects invalid retry options', async () => {
  await expect(removeDirectoryWithRetry('/tmp/unused', {maxAttempts: 0})).rejects.toThrow(
    'maxAttempts must be an integer greater than 0'
  );
  await expect(removeDirectoryWithRetry('/tmp/unused', {baseDelayMs: 0})).rejects.toThrow(
    'baseDelayMs must be a finite number greater than 0'
  );
});

test('removeDirectoryWithRetry() rejects non-integer maxAttempts values', async () => {
  await expect(removeDirectoryWithRetry('/tmp/unused', {maxAttempts: 2.5})).rejects.toThrow(
    'maxAttempts must be an integer greater than 0'
  );
});

test('removeDirectoryWithRetry() rejects non-finite baseDelayMs values', async () => {
  await expect(removeDirectoryWithRetry('/tmp/unused', {baseDelayMs: Number.POSITIVE_INFINITY})).rejects.toThrow(
    'baseDelayMs must be a finite number greater than 0'
  );
});

function requiredPath(value: string | undefined, name: string): string {
  if (!value) throw new Error(`Expected an isolated ${name} directory`);
  return value;
}

test('createIsolatedE2EEnvironment() creates and cleans temp home paths', async () => {
  const isolated = await createIsolatedE2EEnvironment();
  const home = requiredPath(isolated.env.HOME, 'HOME');
  expect(isolated.env.XDG_CONFIG_HOME).toBe(home);
  expect(isolated.env.USERPROFILE).toBe(home);

  await fs.access(home);
  await fs.access(requiredPath(isolated.env.APPDATA, 'APPDATA'));
  await fs.access(requiredPath(isolated.env.LOCALAPPDATA, 'LOCALAPPDATA'));
  await isolated.cleanup();
  await expect(fs.access(home)).rejects.toThrow();
});
