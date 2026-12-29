/** @file Load and verify the complete Chafa sequence before any frame is emitted. */
import {verifyTrace} from './chafa-options';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';

const traceSchema = z.object({symbol: z.string(), path: z.string(), sha256: z.string()});
const frameSchema = z.object({span: z.number(), traces: z.array(traceSchema)});
const manifestSchema = z.object({frames: z.array(frameSchema)});

/** Example: loadFrames(base) rejects a changed final trace before returning any bytes. */
export async function loadFrames(base: string) {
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

  return frames;
}
