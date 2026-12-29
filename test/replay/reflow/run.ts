/**
 * @file Orchestrate fresh, retained and held-divider traces on both xterm buffers.
 * observation.ts samples independently, compare.ts determines the verdict and report.ts persists it.
 */
import type {Page} from 'playwright';
import type {Probe} from '../launch';
import {resetBuffer, resize, selectPrefix, settle, writeBytes} from './browser';
import type {Evidence} from './evidence';
import {observe, verdict, type Readers, type Step} from './observation';
import {alternateBytes, fixtureDigest, primaryBytes, returnBytes} from './oracle';
import {createReport} from './report';
import {beginSplitter, type FittedGrid} from './splitter';

type Ports = {readers: Readers; evidence: Evidence; webGLRendererMaxContexts: number};
type RecordStep = (step: Step) => Promise<void>;
type Sequence = {
  page: Page;
  record: RecordStep;
  cycle: number;
  expectedWrites: number;
  phase: Step['phase'];
  move?: (columns: number) => Promise<FittedGrid>;
};
const widths = [
  ['original', 12],
  ['narrow', 9],
  ['wide', 16],
  ['restored', 12]
] as const;

async function widthCycle(sequence: Sequence, buffer: 'primary' | 'alternate') {
  const {page, cycle, expectedWrites, phase, move, record} = sequence;
  for (const [stage, columns] of widths) {
    if (!move && stage !== 'original') await resize(page, columns);
    const fit = await move?.(columns);
    await record({id: `${buffer}-${stage}`, phase, cycle, expectedWrites, fit});
  }
}

async function traceBuffer(sequence: Sequence, buffer: 'primary' | 'alternate', retained: number) {
  await widthCycle(sequence, buffer);
  for (let cycle = 1; cycle < retained; cycle++) {
    await widthCycle({...sequence, phase: 'retained', cycle}, buffer);
  }
}

async function freshCycle(page: Page, record: RecordStep, cycle: number, cycles: number) {
  const schedule = cycles > 1 ? cycle : -1;
  const retained = cycle === cycles - 1 ? cycles : 1;
  await resetBuffer(page);
  const primary = await writeBytes(page, primaryBytes, schedule);
  await selectPrefix(page);
  const sequence: Sequence = {page, record, cycle, expectedWrites: primary, phase: 'fresh'};
  await traceBuffer(sequence, 'primary', retained);
  const alternate = primary + (await writeBytes(page, alternateBytes, schedule));
  await traceBuffer({...sequence, expectedWrites: alternate}, 'alternate', retained);
  const expectedWrites = alternate + (await writeBytes(page, returnBytes, schedule));
  await record({phase: 'fresh', id: 'primary-returned', cycle, expectedWrites});
  return expectedWrites;
}

async function splitterCycle(page: Page, record: RecordStep, expectedWrites: number) {
  const drag = await beginSplitter(page);
  try {
    await drag.move(12);
    await selectPrefix(page);
    const sequence: Sequence = {page, record, cycle: 0, expectedWrites, phase: 'splitter', move: drag.move};
    await widthCycle(sequence, 'primary');
    const alternate = expectedWrites + (await writeBytes(page, alternateBytes));
    await widthCycle({...sequence, expectedWrites: alternate}, 'alternate');
    const returned = alternate + (await writeBytes(page, returnBytes));
    await record({
      id: 'primary-returned',
      phase: 'splitter',
      cycle: 0,
      expectedWrites: returned,
      fit: await drag.move(12)
    });
    return drag.before;
  } finally {
    await drag.release();
  }
}

/** Example: runReflow(probe,ports) checks all observations before marking the replay complete. */
export async function runReflow(probe: Probe, {readers, evidence, webGLRendererMaxContexts}: Ports) {
  const {page, actual, revision, build, rounds: cycles} = probe;
  const report = createReport(evidence, {
    revision,
    actual,
    build,
    cycles,
    webGLRendererMaxContexts,
    fixtureDigest: fixtureDigest()
  });
  await evidence.trace(Buffer.concat([primaryBytes, alternateBytes, returnBytes]));
  let mismatch = false;
  const record = async (step: Step) => {
    await settle(page);
    const sample = await observe(readers);
    const differences = verdict(step, sample, actual);
    mismatch = differences.length > 0;
    await report.persist(step, sample, differences);
    if (mismatch) throw new Error(`${step.id}: ${differences.join('; ')}`);
  };
  let expectedWrites = 0;
  for (let cycle = 0; cycle < cycles; cycle++) expectedWrites = await freshCycle(page, record, cycle, cycles);
  const before = await splitterCycle(page, record, expectedWrites).catch(async (error: unknown) => {
    if (!mismatch) await report.splitterFailed(error);
    throw error;
  });
  await report.pass(before);
  console.log(`${revision} ${actual}: ${cycles} cycles, ${report.count()} checkpoints`);
}
