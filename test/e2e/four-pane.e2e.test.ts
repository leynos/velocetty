/** @file Exercise four packaged PTYs through restore and recovery on success and failure. */
import {expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {waitForCondition} from './terminal-restore-probe';
import type {SampleEvidence} from '../replay/four-pane/sample-evidence';
import {samplePanes} from '../replay/four-pane/observe';
import {scheduledTransition} from '../replay/four-pane/schedule';
import {exercise, type WorkloadSurface} from '../replay/four-pane/workload-ui';
import {createRestoreRecorder} from '../replay/four-pane/restore-failure-evidence';
import {runConfigured} from '../replay/four-pane/run';

const packaged = process.env.RUN_FOUR_PANE === '1' ? test : test.skip;
const paths = z.object({FOUR_PANE_APP: z.string().min(1), FOUR_PANE_OUTPUT: z.string().min(1)});
const record = z.object({
  label: z.string().optional(),
  state: z.array(z.unknown()).optional(),
  hashes: z.array(z.string()).optional(),
  recovered: z.array(z.boolean()).optional(),
  complete: z.boolean().optional(),
  failure: z.array(z.unknown()).optional()
});
const evidence = z.object({events: z.array(record)});

async function checkEvidence(folder: string, failed: boolean) {
  const data = await readFile(path.join(folder, 'events.json'), 'utf8');
  const {events} = evidence.parse(JSON.parse(data));
  const checkpoint = events.filter((event) => event.label || event.recovered);
  expect(checkpoint.map((event) => event.label ?? 'recovery')).toEqual(['initial', 'restored', 'recovery']);
  expect(checkpoint.at(-1)?.recovered).toEqual([true, true, true, true]);
  for (const event of checkpoint) {
    expect(event.state).toHaveLength(4);
    const label = event.label ?? 'recovery';
    const files = await Promise.all([0, 1, 2, 3].map((index) => readFile(path.join(folder, `${label}-${index}.png`))));
    expect(event.hashes).toEqual(files.map((file) => createHash('sha256').update(file).digest('hex')));
  }
  if (failed) expect(events.at(-1)?.failure).toHaveLength(4);
  else expect(events.at(-1)?.complete).toBeTrue();
}

async function seedMarkers({page}: WorkloadSurface) {
  const markers = ['01 07 comm', 'notcurses-demo', 'BAUD-CHAFA-2', 'EffectRegistry Demo'];
  for (const [index, marker] of markers.entries()) {
    await page.locator('.term_wrapper').nth(index).click();
    await page.keyboard.type(`echo '${marker.slice(0, 4)}''${marker.slice(4)}'`, {delay: 15});
    await page.keyboard.press('Enter');
  }
  await waitForCondition(
    async () => {
      const panes = await samplePanes(page);
      return markers.every((marker, index) => panes[index]?.lines.includes(marker));
    },
    10_000,
    'Missing synthetic transition markers'
  );
}

async function checkTransition(run: WorkloadSurface & {evidence: SampleEvidence}) {
  await seedMarkers(run);
  const before = await samplePanes(run.page);
  const start = run.clock.now();
  const result = await scheduledTransition({
    step: 0,
    elapsed: () => run.clock.now() - start,
    writer: run.evidence,
    perform: () => exercise(run, 0, createRestoreRecorder(run.evidence))
  });
  if (!result) throw new Error('Skipped scheduled transition');
  expect(result).toMatchObject({
    focus: 0,
    minimized: true,
    zoom: 'in',
    requestedTheme: '#102438',
    restoreGlyphFailure: null
  });
  expect(result.divider.after).not.toBe(result.divider.before);
  expect(result.restoreGlyphs.map((item) => item.status)).toEqual(['verified', 'verified', 'verified', 'verified']);
  const after = await samplePanes(run.page);
  expect(after.map((pane) => pane.uid)).toEqual(before.map((pane) => pane.uid));
  for (const pane of after) {
    expect(pane.background).toBe(result.requestedTheme);
    expect(pane.fontSize).toBeGreaterThan(before[0].fontSize ?? 0);
  }
}

packaged(
  'four shells recover after sentinel restore and a scheduled transition with a rejected measurement',
  async () => {
    const {FOUR_PANE_APP: binary, FOUR_PANE_OUTPUT: root} = paths.parse(process.env);
    const config = {
      binary,
      backend: 'gpu-off' as const,
      folder: path.join(root, 'sentinel'),
      seconds: 0,
      baudDir: null
    };
    await runConfigured(config);
    await checkEvidence(config.folder, false);
    const failing = {...config, folder: path.join(root, 'failed'), seconds: 1, baudDir: root};
    const failure = new Error('Synthetic measurement failed');
    await expect(
      runConfigured(failing, async (run) => {
        await checkTransition(run);
        throw failure;
      })
    ).rejects.toBe(failure);
    await checkEvidence(failing.folder, true);
  },
  180_000
);
