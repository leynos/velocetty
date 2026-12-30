/**
 * @file Compose PTY waits with fixture scheduling and terminal preparation.
 * This module builds the replay's PTY command port from protocol, schedule and
 * session helpers; `pty-runtime.ts` supplies the Electron wait adapters.
 */
import path from 'node:path';
import type {Page} from 'playwright';
import {parseLocale} from './writer-locale';
import {files, parseEmissions, type Request} from './protocol';
import {parsedThrough} from './probe';
import manifest from './fixtures/synthetic-v1/manifest.json';
import {cuts, previousDeadline} from './schedule';
import type {PtyFiles} from './pty-files';
import {defaultPtyTimeouts, type PtyTimeouts, type PtyWaitPorts} from './pty-options';
import {preparePtySession} from './pty-session';

type ScheduleRange = Readonly<{
  start: number;
  end: number;
  barrier?: 'writer' | 'parser';
  io: PtyFiles;
}>;

/** Example: createPtyCommands(waits).prepare(page, home, null, io) prepares a replay pane. */
export function createPtyCommands(
  waits: PtyWaitPorts,
  timeouts: PtyTimeouts = defaultPtyTimeouts,
  schedule: readonly Request[] = manifest.chunks
) {
  async function waitForParser(page: Page, offset: number) {
    await waits.condition(() => parsedThrough(page, offset), timeouts.parserMs, 'Parser checkpoint timed out');
  }

  async function deliver(page: Page, home: string, bytes: Buffer, {offset, io}: {offset: number | null; io: PtyFiles}) {
    await io.writeFile(path.join(home, files.block), bytes);
    await io.writeFile(path.join(home, files.go), '');
    if (offset !== null) await waitForParser(page, offset);
    await waits.condition(
      async () => !(await io.exists(path.join(home, files.go))),
      timeouts.acknowledgementMs,
      'PTY acknowledgement missing'
    );
  }

  async function deliverSchedule(page: Page, home: string, trace: Buffer, range: ScheduleRange) {
    const {start, end, io} = range;
    const requested = cuts(schedule, start, end);
    const previousAtMs = previousDeadline(schedule, start);
    const reply = await sendRequests({
      page,
      home,
      trace,
      requested,
      previousAtMs,
      offset: range.barrier === 'writer' ? null : end,
      io,
      deliver
    });
    const emitted = parseEmissions(reply, requested);
    return {requested, emitted};
  }

  return {
    prepare: (page: Page, home: string, size: {columns: number; rows: number} | null, io: PtyFiles) =>
      preparePtySession({page, home, size, io, waits, timeouts}),
    deliver,
    waitForParser,
    deliverSchedule,
    readShellLocale: (home: string, io: PtyFiles) => readShellLocale(home, io)
  };
}

/** Example: readShellLocale(home, io) parses the writer's locale record after delivery. */
export async function readShellLocale(home: string, io: PtyFiles) {
  return parseLocale(await io.readText(path.join(home, 'locale')));
}

async function sendRequests({
  page,
  home,
  trace,
  requested,
  previousAtMs,
  offset,
  io,
  deliver
}: {
  page: Page;
  home: string;
  trace: Buffer;
  requested: Request[];
  previousAtMs: number;
  offset: number | null;
  io: PtyFiles;
  deliver: (page: Page, home: string, bytes: Buffer, options: {offset: number | null; io: PtyFiles}) => Promise<void>;
}) {
  await io.writeFile(path.join(home, files.requests), JSON.stringify({chunks: requested, previousAtMs}));
  await deliver(page, home, trace, {offset, io});
  return io.readText(path.join(home, files.emissions));
}

export type PtyCommands = ReturnType<typeof createPtyCommands>;
