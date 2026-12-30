/**
 * @file Verify PTY waits, file transport and locale reads stay behind ports.
 * The tests exercise handshake, session preparation and fixture delivery in
 * `pty.ts` without requiring a live shell or Electron process.
 */
import path from 'node:path';
import {expect, test} from 'bun:test';
import type {Page} from 'playwright';
import type {PtyFiles} from '../replay/pty-files';
import {establishHandshake} from '../replay/pty-handshake';
import {createPtyCommands} from '../replay/pty';
import {defaultPtyTimeouts, type PtyTimeouts, type PtyWaitPorts} from '../replay/pty-options';
import {preparePtySession} from '../replay/pty-session';

function asTestDouble<T>(value: unknown): T {
  // SAFETY: The handshake calls only the locator and keyboard methods supplied here.
  return value as T;
}

function fakePage(events: string[]): Page {
  return asTestDouble<Page>({
    locator: (selector: string) => ({
      first: () => ({
        click: async () => {
          events.push(`click:${selector}`);
        }
      })
    }),
    keyboard: {
      insertText: async () => {
        events.push('shell-command');
      },
      press: async (key: string) => {
        events.push(`press:${key}`);
      }
    }
  });
}

function fakeFiles(events: string[], emissions: string): PtyFiles {
  return {
    copyFile: async (_source, destination) => {
      events.push(`copy:${destination}`);
    },
    symlink: async (_source, destination) => {
      events.push(`symlink:${destination}`);
    },
    writeFile: async (destination) => {
      events.push(`write:${destination}`);
    },
    readText: async (source) => {
      events.push(`read:${source}`);
      return emissions;
    },
    exists: async (source) => {
      events.push(`exists:${source}`);
      return false;
    },
    executablePath: '/test/bun'
  };
}

function waits(events: string[]): PtyWaitPorts {
  return {
    rendererReady: async (_page, timeoutMs) => {
      events.push(`ready:${timeoutMs}`);
    },
    condition: async (condition, timeoutMs, message) => {
      events.push(`condition:${timeoutMs}:${message}`);
      if (!(await condition())) throw new Error(message);
    }
  };
}

test('the handshake uses injected readiness and file ports with configured timeouts', async () => {
  const events: string[] = [];
  const timeouts: PtyTimeouts = {
    ...defaultPtyTimeouts,
    rendererReadyMs: 37,
    handshakeMs: 43
  };

  await establishHandshake({
    page: fakePage(events),
    home: '/profile',
    io: fakeFiles(events, ''),
    waits: waits(events),
    timeouts
  });

  expect(events).toEqual([
    'ready:37',
    'click:.xterm',
    `copy:${path.join('/profile', 'writer.ts')}`,
    `copy:${path.join('/profile', 'protocol.ts')}`,
    `copy:${path.join('/profile', 'schedule.ts')}`,
    `symlink:${path.join('/profile', 'bun')}`,
    'shell-command',
    'press:Enter',
    `write:${path.join('/profile', 'block')}`,
    `write:${path.join('/profile', 'go')}`,
    'condition:43:PTY handshake timed out',
    `exists:${path.join('/profile', 'go')}`
  ]);
});

test('the initial fit settles before probe installation reapplies fixture geometry', async () => {
  const events: string[] = [];

  await preparePtySession(
    {
      page: fakePage(events),
      home: '/profile',
      size: {columns: 12, rows: 4},
      io: fakeFiles(events, ''),
      waits: waits(events),
      timeouts: defaultPtyTimeouts
    },
    {
      waitForFit: async (_page, timeoutMs) => {
        events.push(`fit:${timeoutMs}`);
      },
      installProbe: async (_page, size) => {
        events.push(`install:${size?.columns}x${size?.rows}`);
        return async () => {};
      }
    }
  );

  expect(events.slice(-2)).toEqual(['fit:500', 'install:12x4']);
});

test('schedule delivery returns timing only and leaves locale reading to its caller', async () => {
  const events: string[] = [];
  const commands = createPtyCommands(waits(events), {
    ...defaultPtyTimeouts,
    acknowledgementMs: 29
  });
  const result = await commands.deliverSchedule(fakePage(events), '/profile', Buffer.from('x'), {
    start: 0,
    end: 1,
    barrier: 'writer',
    io: fakeFiles(events, JSON.stringify([{offset: 0, length: 1, atMs: 0, sentMs: 0}]))
  });

  expect(Object.keys(result)).toEqual(['requested', 'emitted']);
  expect(events).toContain('condition:29:PTY acknowledgement missing');
  expect(events).toContain(`read:${path.join('/profile', 'emissions')}`);
  expect(events).not.toContain(`read:${path.join('/profile', 'locale')}`);
});

test('a resumed recap range uses the custom byte cuts and preceding deadline', async () => {
  const events: string[] = [];
  const previous = {offset: 0, length: 2, atMs: 17};
  const next = {offset: 2, length: 3, atMs: 42};
  const emissions = [{...next, sentMs: 43}];
  const io = fakeFiles(events, JSON.stringify(emissions));
  const requests: unknown[] = [];
  const commands = createPtyCommands(waits(events), defaultPtyTimeouts, [previous, next]);
  const result = await commands.deliverSchedule(fakePage(events), '/profile', Buffer.from('abcde'), {
    start: 2,
    end: 5,
    barrier: 'writer',
    io: {
      ...io,
      writeFile: async (destination, data) => {
        if (destination === path.join('/profile', 'requests')) requests.push(JSON.parse(data.toString()));
        await io.writeFile(destination, data);
      }
    }
  });
  expect(requests).toEqual([{chunks: [next], previousAtMs: 17}]);
  expect(result.requested).toEqual([next]);
  expect(result.emitted).toEqual(emissions);
});

test('the shipped timeouts retain the established replay limits', () => {
  expect(defaultPtyTimeouts).toEqual({
    rendererReadyMs: 45_000,
    handshakeMs: 10_000,
    acknowledgementMs: 10_000,
    parserMs: 10_000,
    fitDebounceMs: 500
  });
});
