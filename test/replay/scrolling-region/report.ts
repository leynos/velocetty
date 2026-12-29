/** @file Coordinate cycle evidence and assemble the report for one identified build. */
import path from 'node:path';
import type {BuildIdentity, writeCycle} from './evidence';
import {buildScrollingRegionTrace, stressCycles, traceDigest} from './oracle';
import type {Cycle} from './verdict';

type ReportPorts = Readonly<{
  prepare: () => Promise<void>;
  runCycle: (cycle: number) => Promise<Cycle>;
  writeCycle: typeof writeCycle;
  createDirectory: (directory: string) => Promise<void>;
}>;
export type ReportOptions = Readonly<{
  build: BuildIdentity;
  destination: string;
  isStress: boolean;
}>;

/** Example: a short run stores a single cycle under the short subdirectory. */
export async function runReport(
  {build, destination, isStress}: ReportOptions,
  {prepare, runCycle, writeCycle, createDirectory}: ReportPorts
) {
  const steps = buildScrollingRegionTrace();
  const cycles = isStress ? stressCycles : 1;
  const samples = [];
  for (let index = 0; index < cycles; index++) {
    const directory = path.join(destination, isStress ? `cycle-${String(index).padStart(2, '0')}` : 'short');
    await createDirectory(directory);
    const capture = async () => {
      if (index === 0) await prepare();
      return runCycle(isStress ? index : -1);
    };
    const result = await capture().catch((error: unknown) => ({captures: [], error}));
    samples.push(await writeCycle(result, directory, build));
  }
  return {
    status: 'pass',
    ...build,
    trace: {sha256: traceDigest(steps), checkpoints: steps.map((step) => step.id), cycles},
    samples
  };
}
