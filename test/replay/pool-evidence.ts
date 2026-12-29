/**
 * @file Confine screenshots and JSON reports to one context pool run directory.
 * pool-launch.ts can provide a writer before a page is available. context-pool.ts
 * uses the same adapter with a live page. pool-recorder.ts depends on the writer
 * interface so tests can exercise disk failures without starting Electron.
 */
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';

import type {Checkpoint} from './pool-recorder';
import type {PaneState} from './pool-probe';

import type {verifyFinalCheckpoint} from './pool-verification';

export type PoolReport = {checkpoints: Checkpoint[]; negativeControls?: ReturnType<typeof verifyFinalCheckpoint>};
export type Observation = {observed: PaneState[]} | {observed: null; observationError: string};
type FailureOutcome = Observation & {error: string; failureScreenshotError?: string};
type Outcome = PoolReport & (Required<PoolReport> | FailureOutcome);

export type PoolWriter = {
  screenshot: (picture: string) => Promise<void>;
  json: (name: 'report.json' | 'failure.json', data: Outcome) => Promise<void>;
};

/** For example, writer.json('report.json', report) saves the completed run. */
export function poolWriter(page: Page | undefined, destination: string): PoolWriter {
  return {
    screenshot: async (picture) => {
      if (!page) throw new Error('Cannot capture a screenshot without an available page');
      await page.screenshot({path: path.join(destination, picture)});
    },
    json: (name, data) => writeFile(path.join(destination, name), JSON.stringify(data, null, 2))
  };
}
