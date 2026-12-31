/**
 * @file Emit timed PTY chunks from the disposable Bash child started by pty.ts.
 * The injected clock and sinks let replay-comparison.test.ts check scheduling
 * without sleeping or using a terminal. The CLI uses synchronous writes.
 */
import {readFileSync, writeFileSync, writeSync} from 'node:fs';
import {files, type ScheduleRequest, type Emission} from './protocol';
import {remainingDelay} from './schedule';
import path from 'node:path';

type Writer = {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  write: (offset: number, length: number) => number;
  emit: (emission: Emission) => void;
};

/** Example: a 44 ms request after a 40 ms checkpoint waits four milliseconds. */
export async function writeSchedule({chunks, previousAtMs}: ScheduleRequest, writer: Writer) {
  const started = writer.now();
  for (const chunk of chunks) {
    const remaining = remainingDelay(chunk.atMs, previousAtMs, writer.now() - started);
    if (remaining > 0) await writer.sleep(remaining);
    const sentMs = writer.now() - started;
    if (writer.write(chunk.offset, chunk.length) !== chunk.length) throw new Error('Short PTY write');
    writer.emit({...chunk, sentMs});
  }
}

async function main(home: string) {
  const bytes = readFileSync(path.join(home, files.block));
  const request: ScheduleRequest = JSON.parse(readFileSync(path.join(home, files.requests), 'utf8'));
  const emissions: Emission[] = [];
  await writeSchedule(request, {
    now: () => performance.now(),
    sleep: (ms) => Bun.sleep(ms),
    write: (offset, length) => writeSync(1, bytes, offset, length),
    emit: (sample) => emissions.push(sample)
  });
  writeFileSync(path.join(home, files.emissions), JSON.stringify(emissions));
  writeFileSync(
    path.join(home, 'locale'),
    JSON.stringify({LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LC_CTYPE: process.env.LC_CTYPE})
  );
}

if (import.meta.main) await main(import.meta.dir);
