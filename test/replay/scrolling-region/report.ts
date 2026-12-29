/** @file Coordinate cycle evidence and assemble the report for one identified build. */
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import type {PtyChannel} from './channel';
import {type BuildIdentity, writeCycle} from './evidence';
import {buildScrollingRegionTrace, stressCycles, traceDigest} from './oracle';
import {prepare, runCycle} from './runner';

type ReportOptions = Readonly<{
  page: Page;
  channel: PtyChannel;
  build: BuildIdentity;
  destination: string;
  isStress: boolean;
}>;

/** Example: a short run stores a single cycle under the short subdirectory. */
export async function runReport({page, channel, build, destination, isStress}: ReportOptions) {
  const steps = buildScrollingRegionTrace();
  const cycles = isStress ? stressCycles : 1;
  const samples = [];
  for (let index = 0; index < cycles; index++) {
    const directory = path.join(destination, isStress ? `cycle-${String(index).padStart(2, '0')}` : 'short');
    await mkdir(directory, {recursive: true});
    const capture = async () => {
      if (index === 0) await prepare(page, channel);
      return runCycle(page, channel, isStress ? index : -1);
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
