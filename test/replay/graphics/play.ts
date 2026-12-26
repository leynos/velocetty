/** @file Replay pinned graphics traces into a PTY for visual comparison. */
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';

const traceSchema = z.object({symbol: z.string(), path: z.string(), sha256: z.string()});
const frameSchema = z.object({span: z.number(), traces: z.array(traceSchema)});
const manifestSchema = z.object({frames: z.array(frameSchema)});

const workload = process.argv[2];
if (workload !== 'chafa') throw new Error('Available workload: chafa');
const durationArgument = process.argv.find((argument) => argument.startsWith('--duration='));
const durationSeconds = Number(durationArgument?.slice('--duration='.length) ?? '0');
if (!Number.isFinite(durationSeconds) || durationSeconds < 0) throw new Error('Invalid duration');
const periodArgument = process.argv.find((argument) => argument.startsWith('--period-ms='));
const periodMs = Number(periodArgument?.slice('--period-ms='.length) ?? '700');
if (!Number.isFinite(periodMs) || periodMs < 50) throw new Error('Invalid period');

const base = path.resolve(import.meta.dir, 'fixtures/chafa');
const manifestFile = path.join(base, 'manifest.json');
const manifestText = await readFile(manifestFile, 'utf8');
const manifest = manifestSchema.parse(JSON.parse(manifestText));
const frames = await Promise.all(
  manifest.frames.flatMap((frame, index) =>
    frame.traces.map(async (trace) => {
      const bytes = await readFile(path.join(base, trace.path));
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (sha256 !== trace.sha256) throw new Error(`Trace digest mismatch: ${trace.path}`);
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
