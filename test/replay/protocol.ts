/** @file Share file names and validate acknowledgements from the disposable Bun writer. */
export const files = {block: 'block', go: 'go', requests: 'requests', emissions: 'emissions'} as const;
export type Request = {offset: number; length: number; atMs: number};
export type ScheduleRequest = {chunks: Request[]; previousAtMs: number};
type Emission = Request & {sentMs: number};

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
