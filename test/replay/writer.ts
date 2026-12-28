/** @file Disposable Bash child. Use synchronous PTY writes so Bun cannot coalesce manifest chunks. */
import {readFileSync, writeFileSync, writeSync} from 'node:fs';
import {files, type Request} from './protocol';
import path from 'node:path';

/** Write at the original relative deadline, including splits within UTF-8 and CSI sequences. */
async function writeSchedule(home: string) {
  const bytes = readFileSync(path.join(home, files.block));
  const chunks: Request[] = JSON.parse(readFileSync(path.join(home, files.requests), 'utf8'));
  const started = performance.now();
  const emissions = [];
  for (const chunk of chunks) {
    // Stop the fixture clock during checkpoint capture. Resume with the same
    // relative deadlines so a pre-empted writer can catch up without drift.
    const remaining = chunk.atMs - chunks[0].atMs - (performance.now() - started);
    if (remaining > 0) await Bun.sleep(remaining);
    const sentMs = performance.now() - started;
    const written = writeSync(1, bytes, chunk.offset, chunk.length);
    if (written !== chunk.length) throw new Error('Short PTY write');
    emissions.push({...chunk, sentMs});
  }
  writeFileSync(path.join(home, files.emissions), JSON.stringify(emissions));
}

await writeSchedule(import.meta.dir);
