/** @file Persist the exact frame that was compared and retain the build identity for triage. */
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {PictureError} from './pixels';
import type {Cycle} from './verdict';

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

type Capture = Readonly<{checkpoint: {id: string; differences: readonly string[]}; png?: Buffer}>;

/** Example: a failed stress guard saves its PNG and build details before aborting the replay. */
export async function writeEvidenceOrThrowMismatch(
  {checkpoint, png}: Capture,
  evidenceDir: string,
  build: BuildIdentity
) {
  if (png) await writeFile(path.join(evidenceDir, `${checkpoint.id}.png`), png);
  if (checkpoint.differences.length === 0) return;
  await writeFile(path.join(evidenceDir, 'mismatch.json'), JSON.stringify({...build, ...checkpoint}, null, 2));
  throw new ReplayMismatch(`${checkpoint.id}: ${checkpoint.differences.join('; ')}`, build);
}

/** Example: a mismatch needs a control before it can be classified as a regression. */
export function failureReport(error: unknown) {
  if (error instanceof ReplayMismatch) return {...error.build, status: 'unclassified_mismatch', error: String(error)};
  if (error instanceof InfrastructureFailure)
    return {...error.build, status: 'infrastructure_failure', error: String(error)};
  return {status: 'infrastructure_failure', error: String(error)};
}

class InfrastructureFailure extends Error {
  constructor(
    readonly build: BuildIdentity,
    cause: unknown
  ) {
    super(String(cause), {cause});
    this.name = 'InfrastructureFailure';
  }
}

/** Example: keep the failing PNG even if its blank pixels prevent row measurement. */
export async function writeCycle({captures, error}: Cycle, directory: string, build: BuildIdentity) {
  const samples = captures.map((capture) => capture.checkpoint);
  // A later stress cycle can fail before the top-level success report is written.
  await writeFile(path.join(directory, 'observations.json'), JSON.stringify({...build, samples}, null, 2));
  for (const capture of captures) await writeEvidenceOrThrowMismatch(capture, directory, build);
  if (error instanceof PictureError) await writeFile(path.join(directory, `${error.id}.png`), error.png);
  if (error !== undefined) throw new InfrastructureFailure(build, error);
  return samples;
}
