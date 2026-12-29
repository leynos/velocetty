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
import {beginSplitter, prepareSplitter, releasedFit, type FittedGrid} from './splitter';

type Ports = {readers: Readers; evidence: Evidence; webGLRendererMaxContexts: number};
type RecordStep = (step: Step) => Promise<void>;
type Sequence = {
  measure: (columns: number, stage: string) => Promise<FittedGrid | undefined>;
  record: RecordStep;
  cycle: number;
  expectedWrites: number;
  phase: Step['phase'];
};
const widths = [
  ['original', 12],
  ['narrow', 9],
  ['wide', 16],
  ['restored', 12]
] as const;

async function widthCycle(sequence: Sequence, buffer: 'primary' | 'alternate') {
  const {cycle, expectedWrites, phase, measure, record} = sequence;
  let fit: FittedGrid | undefined;
  for (const [stage, columns] of widths) {
    fit = await measure(columns, stage);
    await record({id: `${buffer}-${stage}`, phase, cycle, expectedWrites, fit});
  }
  return fit;
}

async function traceBuffer(sequence: Sequence, buffer: 'primary' | 'alternate', retained: number) {
  await widthCycle(sequence, buffer);
  for (let cycle = 1; cycle < retained; cycle++) {
    await widthCycle({...sequence, phase: 'retained', cycle}, buffer);
  }
}

type FreshPorts = {
  reset: () => Promise<void>;
  selectPrefix: () => Promise<void>;
  resize: (columns: number) => Promise<void>;
  write: (bytes: Uint8Array, schedule: number) => Promise<number>;
  record: RecordStep;
};

async function freshCycle(ports: FreshPorts, cycle: number, cycles: number) {
  const {record} = ports;
  const schedule = cycles > 1 ? cycle : -1;
  const retained = cycle === cycles - 1 ? cycles : 1;
  await ports.reset();
  const primary = await ports.write(primaryBytes, schedule);
  await ports.selectPrefix();
  const sequence: Sequence = {
    measure: async (columns, stage): Promise<undefined> => {
      if (stage !== 'original') await ports.resize(columns);
    },
    record,
    cycle,
    expectedWrites: primary,
    phase: 'fresh'
  };
  await traceBuffer(sequence, 'primary', retained);
  const alternate = primary + (await ports.write(alternateBytes, schedule));
  await traceBuffer({...sequence, expectedWrites: alternate}, 'alternate', retained);
  const expectedWrites = alternate + (await ports.write(returnBytes, schedule));
  await record({phase: 'fresh', id: 'primary-returned', cycle, expectedWrites});
  return expectedWrites;
}

/** Example: freshCycles(ports, 10) retains both buffers on the last cycle and returns its write count. */
export async function freshCycles(ports: FreshPorts, cycles: number) {
  let expectedWrites = 0;
  for (let cycle = 0; cycle < cycles; cycle++) expectedWrites = await freshCycle(ports, cycle, cycles);
  return expectedWrites;
}

type SplitterPorts = {
  begin: () => ReturnType<typeof beginSplitter>;
  releasedFit: () => Promise<FittedGrid>;
  selectPrefix: () => Promise<void>;
  record: RecordStep;
  write: (bytes: Uint8Array) => Promise<number>;
};

async function dragBuffer(ports: SplitterPorts, buffer: 'primary' | 'alternate', expectedWrites: number) {
  const drag = await ports.begin();
  let heldFit: FittedGrid | undefined;
  try {
    if (buffer === 'primary') {
      await drag.move(12);
      await ports.selectPrefix();
    }
    heldFit = await widthCycle(
      {record: ports.record, cycle: 0, expectedWrites, phase: 'splitter', measure: drag.move},
      buffer
    );
  } finally {
    await drag.release();
  }
  if (!heldFit) throw new Error('Missing fitted grid before release');
  const fit = await ports.releasedFit();
  await ports.record({phase: 'released', id: `${buffer}-restored`, cycle: 0, expectedWrites, heldFit, fit});
  return heldFit;
}

/** Example: splitterCycle checks each release before the next buffer switch can hide a discrepancy. */
export async function splitterCycle(ports: SplitterPorts, expectedWrites: number) {
  await dragBuffer(ports, 'primary', expectedWrites);
  const alternate = expectedWrites + (await ports.write(alternateBytes));
  const heldFit = await dragBuffer(ports, 'alternate', alternate);
  const returned = alternate + (await ports.write(returnBytes));
  await ports.record({
    id: 'primary-returned',
    phase: 'released',
    cycle: 0,
    expectedWrites: returned,
    heldFit,
    fit: await ports.releasedFit()
  });
}

async function runSplitter(page: Page, record: RecordStep, expectedWrites: number) {
  const before = await prepareSplitter(page);
  await splitterCycle(
    {
      begin: () => beginSplitter(page),
      releasedFit: () => releasedFit(page),
      selectPrefix: () => selectPrefix(page),
      write: (bytes) => writeBytes(page, bytes),
      record
    },
    expectedWrites
  );
  return before;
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
  const expectedWrites = await freshCycles(
    {
      record,
      reset: () => resetBuffer(page),
      selectPrefix: () => selectPrefix(page),
      resize: (columns) => resize(page, columns),
      write: (bytes, schedule) => writeBytes(page, bytes, schedule)
    },
    cycles
  );
  const before = await runSplitter(page, record, expectedWrites).catch(async (error: unknown) => {
    if (!mismatch) await report.splitterFailed(error);
    throw error;
  });
  await report.pass(before);
  console.log(`${revision} ${actual}: ${cycles} cycles, ${report.count()} checkpoints`);
}
