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
  page: Pick<Page, 'screenshot'>;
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

/** Example: fileBorderEvidenceWriter stores a JSON report and failure crops in the requested destination. */
export const fileBorderEvidenceWriter: BorderEvidenceWriter = {
  difference: async ({destination, backend, page, record}) => {
    await writeFile(
      path.join(destination, 'difference.json'),
      JSON.stringify({backend, trial: record.trial, trace: record.trace, observed: record.observed})
    );
    await page.screenshot({path: path.join(destination, 'difference.png')});
  },
  report: async ({destination, backend, passes, trials}) => {
    await writeFile(path.join(destination, 'border.json'), JSON.stringify({backend, passes, trials}));
  }
};
