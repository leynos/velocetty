/**
 * @file Persist delayed-wrap reports and failure captures at the filesystem edge.
 * The border runner supplies records and never owns paths or serialization.
 */
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import type {BorderObservation} from './border-reader';
import type {BorderTraceStep, BorderTrial} from './border-trace';

export type BorderTrialRecord = Readonly<{
  trial: BorderTrial;
  trace: readonly BorderTraceStep[];
  observed: readonly BorderObservation[];
}>;

export type BorderDifferenceInput = Readonly<{
  destination: string;
  backend: string;
  page: Pick<Page, 'screenshot' | 'waitForFunction'>;
  record: BorderTrialRecord;
}>;

export type BorderReportInput = Readonly<{
  destination: string;
  backend: string;
  passes: number;
  trials: readonly BorderTrialRecord[];
}>;

export type BorderEvidenceWriter = Readonly<{
  difference: (input: BorderDifferenceInput) => Promise<void>;
  report: (input: BorderReportInput) => Promise<void>;
}>;

/** Example: preserve the failing prefix through two animation frames before capturing it. */
export async function capturePresentedDifference(page: BorderDifferenceInput['page'], destination: string) {
  let presentation: 'two-frames' | 'unverified' = 'two-frames';
  try {
    const presented = await page.waitForFunction(
      () => new Promise<boolean>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))),
      undefined,
      {timeout: 2000}
    );
    await presented.dispose();
  } catch {
    // A stalled compositor is itself useful evidence. Keep the input prefix frozen.
    presentation = 'unverified';
  }
  await page.screenshot({path: path.join(destination, 'difference.png'), timeout: 5000});
  return presentation;
}

/** Example: fileBorderEvidenceWriter stores a JSON report and failure crops in the requested destination. */
export const fileBorderEvidenceWriter: BorderEvidenceWriter = {
  difference: async ({destination, backend, page, record}) => {
    await writeFile(
      path.join(destination, 'difference.json'),
      JSON.stringify({backend, trial: record.trial, trace: record.trace, observed: record.observed})
    );
    const presentation = await capturePresentedDifference(page, destination);
    await writeFile(path.join(destination, 'difference-presentation.json'), JSON.stringify({presentation}));
  },
  report: async ({destination, backend, passes, trials}) => {
    await writeFile(path.join(destination, 'border.json'), JSON.stringify({backend, passes, trials}));
  }
};
