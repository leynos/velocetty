/**
 * @file Share file names and validate acknowledgements from the disposable Bun writer.
 * pty.ts checks the ranges and timing returned by writer.ts to reject missing chunks
 * and unpaced bursts.
 */
import {z} from 'zod';

const name = z.string().min(1);
const locale = z.strictObject({LANG: name, LC_ALL: name, LC_CTYPE: name});

/** Example: reject incomplete locale metadata before publishing shell measurements. */
export function parseLocale(text: string) {
  const result = locale.safeParse(JSON.parse(text));
  if (!result.success) throw new Error('Writer locale mismatch');
  return result.data;
}

export const files = {block: 'block', go: 'go', requests: 'requests', emissions: 'emissions'} as const;
export type Request = {offset: number; length: number; atMs: number};
export type ScheduleRequest = {chunks: Request[]; previousAtMs: number};
export type Emission = Request & {sentMs: number};

/** Example: reject an old emissions file whose byte ranges differ from this request. */
export function parseEmissions(json: string, requested: readonly Request[]): Emission[] {
  const values: unknown = JSON.parse(json);
  if (!Array.isArray(values) || values.length !== requested.length) throw new Error('Writer emission count mismatch');
  return requested.map((chunk, index) => parseEmission(values[index], chunk));
}

function parseEmission(value: Partial<Emission> | null, chunk: Request): Emission {
  if (value?.offset !== chunk.offset || value.length !== chunk.length) throw new Error('Writer byte range mismatch');
  if (value.atMs !== chunk.atMs || !validTime(value.sentMs)) throw new Error('Writer timestamp mismatch');
  return {...chunk, sentMs: value.sentMs};
}

function validTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** Example: reject an unpaced burst even when all byte ranges match. */
export function assertPacing(emissions: readonly Emission[], previousAtMs: number) {
  let previousSent = 0;
  let previousDeadline = previousAtMs;
  for (const {atMs, sentMs, offset} of emissions) {
    const interval = sentMs - previousSent;
    const expected = atMs - previousDeadline;
    const drift = sentMs - (atMs - previousAtMs);
    // Bun rounds fractional sleeps down. Allow one compositor interval for
    // scheduler stalls, but never accept writes a whole chunk early.
    const invalidInterval = interval < 0 || Math.abs(interval - expected) > 17;
    const missedDeadline = drift < -2 || drift > 17;
    if (invalidInterval || missedDeadline) {
      throw new Error(
        `Writer timing mismatch at byte ${offset}: interval ${interval} ms, expected ${expected} ms, drift ${drift} ms`
      );
    }
    previousSent = sentMs;
    previousDeadline = atMs;
  }
}
