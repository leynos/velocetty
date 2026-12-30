/** @file Check every checkpoint and write boundary without starting a browser. */
import {expect, test} from 'bun:test';
import type {Step} from '../replay/reflow/observation';
import {alternateBytes, primaryBytes, returnBytes, stressChunks} from '../replay/reflow/oracle';
import {freshCycles, splitterCycle} from '../replay/reflow/run';

type BufferName = 'primary' | 'alternate';
type Check = Step & {columns: number};

function sweep(buffer: BufferName, phase: Step['phase'], cycle: number, expectedWrites: number): Check[] {
  return [
    {id: `${buffer}-original`, columns: 12, phase, cycle, expectedWrites},
    {id: `${buffer}-narrow`, columns: 9, phase, cycle, expectedWrites},
    {id: `${buffer}-wide`, columns: 16, phase, cycle, expectedWrites},
    {id: `${buffer}-restored`, columns: 12, phase, cycle, expectedWrites}
  ];
}

function fresh(cycle: number, writes: number): Check[] {
  return [
    ...sweep('primary', 'fresh', cycle, writes),
    ...sweep('alternate', 'fresh', cycle, 2 * writes),
    {id: 'primary-returned', columns: 12, phase: 'fresh', cycle, expectedWrites: 3 * writes}
  ];
}

function drags(writes: number): Check[] {
  return [
    ...sweep('primary', 'splitter', 0, writes),
    {id: 'primary-restored', columns: 12, phase: 'released', cycle: 0, expectedWrites: writes},
    ...sweep('alternate', 'splitter', 0, writes + 1),
    {id: 'alternate-restored', columns: 12, phase: 'released', cycle: 0, expectedWrites: writes + 1},
    {id: 'primary-returned', columns: 12, phase: 'released', cycle: 0, expectedWrites: writes + 2}
  ];
}

// Each stress input splits into four writes. The last fresh cycle keeps
// each buffer for nine further sweeps without repeating the input.
const prior = Array.from({length: 9}, (_, cycle) => cycle);
const stress: Check[] = [
  ...prior.flatMap((cycle) => fresh(cycle, 4)),
  ...sweep('primary', 'fresh', 9, 4),
  ...prior.flatMap((cycle) => sweep('primary', 'retained', cycle + 1, 4)),
  ...sweep('alternate', 'fresh', 9, 8),
  ...prior.flatMap((cycle) => sweep('alternate', 'retained', cycle + 1, 8)),
  {id: 'primary-returned', columns: 12, phase: 'fresh', cycle: 9, expectedWrites: 12},
  ...drags(12)
];

const selectPrefix = async () => {};

async function replay(cycles: number) {
  const steps: Check[] = [];
  const inputs: [Uint8Array, number][] = [];
  let columns = 0;
  const record = async ({id, cycle, phase, expectedWrites, fit}: Step) => {
    steps.push({id, cycle, phase, expectedWrites, columns: fit?.columns ?? columns});
  };
  const writes = await freshCycles(
    {
      record,
      selectPrefix,
      reset: async () => {
        columns = 12;
      },
      resize: async (width) => {
        columns = width;
      },
      write: async (bytes, schedule) => {
        inputs.push([bytes, schedule]);
        return schedule === -1 ? 1 : stressChunks(bytes, schedule).length;
      }
    },
    cycles
  );
  const grid = {rows: 20, columns: 12, paneWidth: 120, paneHeight: 400, cellWidth: 10};
  await splitterCycle(
    {
      record,
      selectPrefix,
      begin: async () => ({move: async (width) => ({...grid, columns: width}), release: async () => {}}),
      releasedFit: async () => grid,
      write: async () => 1
    },
    writes
  );
  return {steps, inputs};
}

for (const [cycles, count, expected] of [
  [1, 20, [...fresh(0, 1), ...drags(3)]],
  [10, 173, stress]
] as const) {
  test(`replay produces the exact ${count}-checkpoint schedule`, async () => {
    const {steps, inputs} = await replay(cycles);
    expect(steps).toHaveLength(count);
    expect(steps.filter(({phase}) => phase === 'retained')).toHaveLength(cycles === 10 ? 72 : 0);
    expect(steps).toEqual([...expected]);
    const schedules = cycles === 1 ? [-1] : [...prior, 9];
    expect(inputs).toEqual(
      schedules.flatMap((schedule) => [primaryBytes, alternateBytes, returnBytes].map((bytes) => [bytes, schedule]))
    );
  });
}
