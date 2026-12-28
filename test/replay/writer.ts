/** @file Disposable Bash child. Use synchronous PTY writes so Bun cannot coalesce manifest chunks. */
import {readFileSync, writeFileSync, writeSync} from 'node:fs';
import {files, type ScheduleRequest} from './protocol';
import {remainingDelay} from './schedule';
import path from 'node:path';

/** Write at the original relative deadline, including splits within UTF-8 and CSI sequences. */
async function writeSchedule(home: string) {
  const bytes = readFileSync(path.join(home, files.block));
  const {chunks, previousAtMs}: ScheduleRequest = JSON.parse(readFileSync(path.join(home, files.requests), 'utf8'));
  const started = performance.now();
  const emissions = [];
  for (const chunk of chunks) {
    // The caller supplies the last pre-pause deadline. Preserve its interval
    // to the next write even though each barrier starts a new writer process.
    const remaining = remainingDelay(chunk.atMs, previousAtMs, performance.now() - started);
    if (remaining > 0) await Bun.sleep(remaining);
    const sentMs = performance.now() - started;
    const written = writeSync(1, bytes, chunk.offset, chunk.length);
    if (written !== chunk.length) throw new Error('Short PTY write');
    emissions.push({...chunk, sentMs});
  }
  writeFileSync(path.join(home, files.emissions), JSON.stringify(emissions));
  writeFileSync(
    path.join(home, 'locale'),
    JSON.stringify({LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LC_CTYPE: process.env.LC_CTYPE})
  );
}

await writeSchedule(import.meta.dir);
