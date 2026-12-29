/** @file Read the Chafa manifest and verify every trace before returning the sequence to play.ts. */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {verifyTrace} from './chafa-integrity';

const expectedTraceCount = 16;
const traceSchema = z.object({symbol: z.string(), path: z.string(), sha256: z.string()});
const frameSchema = z.object({span: z.number(), traces: z.array(traceSchema)});
const manifestSchema = z.object({frames: z.array(frameSchema)});

/** Example: parseManifest(text) preserves zoom order and rejects a missing trace. */
export function parseManifest(text: string) {
  const manifest = manifestSchema.parse(JSON.parse(text));
  const traces = manifest.frames.flatMap((frame, zoom) => frame.traces.map((trace) => ({...trace, zoom})));
  if (traces.length !== expectedTraceCount) throw new Error('Expected four zoom levels and four symbol classes');
  return traces;
}

async function readVerifiedTrace(base: string, trace: ReturnType<typeof parseManifest>[number]) {
  const bytes = await readFile(path.join(base, trace.path));
  verifyTrace(bytes, trace);
  return {bytes, zoom: trace.zoom, symbol: trace.symbol};
}

/** Example: loadFrames(base) rejects a changed final trace before returning any bytes. */
export async function loadFrames(base: string) {
  const text = await readFile(path.join(base, 'manifest.json'), 'utf8');
  return Promise.all(parseManifest(text).map((trace) => readVerifiedTrace(base, trace)));
}
