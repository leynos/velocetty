/** @file Persist the exact frame that was compared and retain the build identity for triage. */
import {writeFile} from 'node:fs/promises';
import path from 'node:path';

export type BuildIdentity = Readonly<{
  buildRoot: string;
  requestedRenderer: 'canvas' | 'dom' | 'webgl';
  backend: 'canvas' | 'dom' | 'webgl';
  xterm: string;
  electron: string;
}>;

export class ReplayMismatch extends Error {
  constructor(
    message: string,
    readonly build: BuildIdentity
  ) {
    super(message);
    this.name = 'ReplayMismatch';
  }
}

type Capture = Readonly<{checkpoint: {id: string; differences: readonly string[]}; png: Buffer}>;

/** Example: a failed stress guard saves its PNG and build details before aborting the replay. */
export async function writeEvidenceOrThrowMismatch(
  {checkpoint, png}: Capture,
  evidenceDir: string,
  build: BuildIdentity
) {
  await writeFile(path.join(evidenceDir, `${checkpoint.id}.png`), png);
  if (checkpoint.differences.length === 0) return;
  await writeFile(path.join(evidenceDir, 'mismatch.json'), JSON.stringify({...build, ...checkpoint}, null, 2));
  throw new ReplayMismatch(`${checkpoint.id}: ${checkpoint.differences.join('; ')}`, build);
}

/** Example: a mismatch needs a control before it can be classified as a regression. */
export function failureReport(error: unknown) {
  if (error instanceof ReplayMismatch) return {...error.build, status: 'unclassified_mismatch', error: String(error)};
  return {status: 'infrastructure_failure', error: String(error)};
}
