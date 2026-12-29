/**
 * @file Replay the Chafa traces in fixtures/chafa/manifest.json from generate-chafa.ts.
 * The Linux play-in-pty.py probe launches this player through BAUD_BUN and BAUD_PLAY.
 */
import {parsePlayerOptions, verifyTrace} from './chafa-options';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';

const traceSchema = z.object({symbol: z.string(), path: z.string(), sha256: z.string()});
const frameSchema = z.object({span: z.number(), traces: z.array(traceSchema)});
const manifestSchema = z.object({frames: z.array(frameSchema)});

const {durationSeconds, periodMs} = parsePlayerOptions(process.argv.slice(2));
const base = path.resolve(import.meta.dir, 'fixtures/chafa');
const manifestFile = path.join(base, 'manifest.json');
const manifestText = await readFile(manifestFile, 'utf8');
const manifest = manifestSchema.parse(JSON.parse(manifestText));
const frames = await Promise.all(
  manifest.frames.flatMap((frame, index) =>
    frame.traces.map(async (trace) => {
      const bytes = await readFile(path.join(base, trace.path));
      verifyTrace(bytes, trace);
      return {bytes, label: `BAUD-CHAFA-${index}-${trace.symbol.toUpperCase()}`};
    })
  )
);
if (frames.length !== 16) throw new Error('Expected four zoom levels and four symbol classes');

const deadline = durationSeconds === 0 ? 0 : performance.now() + durationSeconds * 1000;
let played = 0;
do {
  for (const {bytes, label} of frames) {
    // Reset the viewport for each frame so crops are attributable to one trace.
    process.stdout.write('\x1B[H\x1B[2J');
    process.stdout.write(bytes);
    process.stdout.write(`\x1B[20;1H${label}\x1B[K`);
    played++;
    await Bun.sleep(periodMs);
    if (deadline !== 0 && performance.now() >= deadline) break;
  }
} while (deadline !== 0 && performance.now() < deadline);
process.stdout.write(`\x1B[21;1HBAUD-CHAFA-FINAL-${played}\x1B[K\n`);
