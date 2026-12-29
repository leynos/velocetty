/**
 * @file Drive the actual region verdict and persistence path with controlled checkpoint inputs.
 * No display or renderer internals are needed to inject a stale guard or stored line.
 */
import {expect, test} from 'bun:test';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {writeCycle, ReplayMismatch} from '../replay/scrolling-region/evidence';
import {inkRows} from '../replay/scrolling-region/pixels';
import {buildScrollingRegionTrace, geometry} from '../replay/scrolling-region/oracle';
import {replay, verdict} from '../replay/scrolling-region/verdict';

const steps = buildScrollingRegionTrace();
const step = steps[12];
const build = {
  buildRoot: 'candidate',
  requestedRenderer: 'dom',
  backend: 'dom',
  xterm: '6.0.0',
  electron: '45.2.1'
} as const;

function reading() {
  const lines = ['TOP', ...step.expected.rows].map((text) => ({
    text,
    cells: Array.from({length: geometry.columns}, (_, index) => [
      text[index] ?? '',
      1,
      -1,
      -1,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0
    ])
  }));
  return {
    state: {
      lines,
      columns: geometry.columns,
      rows: geometry.rows,
      cursor: [0, 7],
      scrollback: 1,
      writes: [{data: 'input'}]
    },
    visual: {picture: 'hash', guards: {0: 'baseline'}, metrics: {stride: 21, textHeight: 13, firstTextTop: 4}},
    png: Buffer.from('image'),
    delivered: Buffer.from('input')
  };
}

test('read-only verdict compares both stored text and visible attributes', () => {
  const input = reading();
  const baseline = {0: 'baseline'};
  const original = JSON.stringify({step, input, baseline});
  expect(verdict(step, input, baseline).differences).toEqual([]);
  expect(JSON.stringify({step, input, baseline})).toBe(original);
  input.state.lines[0].text = 'OLD';
  input.state.lines[1].cells[6][5] = 1;
  expect(verdict(step, input, baseline).differences).toEqual([
    'stored scrollback rows differ',
    expect.stringContaining('attributes at row 1, column 7')
  ]);
});

test('replay establishes a fresh baseline and stops at the first altered guard', async () => {
  const setup = {...step, baseline: true};
  const stale = reading();
  stale.visual.guards[0] = 'stale';
  const result = await replay([setup, step, step], async (current) => (current.baseline ? reading() : stale));
  expect(result.captures.map((item) => item.checkpoint.differences)).toEqual([
    [],
    ['guard row 1 changed in the picture']
  ]);
});

test('mismatched scrollback writes a report while a clean snapshot writes only a picture', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'region-verdict-'));
  try {
    const input = reading();
    const setup = {...step, baseline: true};
    const clean = await replay([setup], async () => input);
    await writeCycle(clean, dir, build);
    expect(await Bun.file(path.join(dir, 'mismatch.json')).exists()).toBe(false);
    input.state.lines[0].text = 'OLD';
    const corrupt = await replay([setup], async () => input);
    await expect(writeCycle(corrupt, dir, build)).rejects.toBeInstanceOf(ReplayMismatch);
    const json = await readFile(path.join(dir, 'mismatch.json'), 'utf8');
    expect(JSON.parse(json)).toMatchObject({expected: {storedRows: ['TOP']}, actual: {storedRows: ['OLD']}});
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('scanline detection sees the last pixel but ignores subthreshold changes', () => {
  const rgba = [0, 0, 0, 255, 0, 29, 0, 255, 0, 0, 0, 255, 0, 0, 31, 255];
  expect(inkRows({width: 2, height: 2, rgba})).toEqual([false, true]);
});
