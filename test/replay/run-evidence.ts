/**
 * @file Persist replay evidence without coupling capture and soak policy to files.
 * run.ts injects the writer at startup so even early errors leave a bounded report for the CI artefact.
 */
import {mkdir, rename, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {ReplayMismatch} from './compare';
import {retainFrame} from './retain-frame';
import type {paintAndCaptureUntilCurrent} from './presentation';

type Frame = Awaited<ReturnType<typeof paintAndCaptureUntilCurrent>>;

/** Example: buildVisibleReport({samples: []}, [], {}) adds fonts and controls without reading a page. */
export const buildVisibleReport = <T extends object, Fonts, Controls>(
  report: T,
  platformFonts: Fonts,
  controls: Controls
) => ({...report, platformFonts, controls});

/** Example: replayEvidence('evidence').checkpoint({stage: 'capture'}) records the active stage. */
export const replayEvidence = (destination: string) => {
  const file = (name: string) => path.join(destination, name);
  return {
    prepare: () => mkdir(destination, {recursive: true}),
    checkpoint: async (value: unknown) => {
      const progress = file('checkpoint-in-progress.json');
      await writeFile(`${progress}.new`, JSON.stringify(value));
      await rename(`${progress}.new`, progress);
    },
    sample: async (id: string, frame: Frame, samples: unknown) => {
      await retainFrame(destination, id, frame);
      await writeFile(file('samples.json'), JSON.stringify(samples));
    },
    visualEnvironment: (visual: unknown) => writeFile(file('visual-environment.json'), JSON.stringify(visual)),
    startSoak: () => writeFile(file('soak.json'), '[]'),
    soak: (runs: unknown) => writeFile(file('soak.json'), JSON.stringify(runs)),
    visibleReport: (report: unknown) => writeFile(file('report.json'), JSON.stringify(report, null, 2)),
    failure: (mode: string | undefined, fixture: unknown, error: unknown) =>
      writeFile(file('failure.json'), JSON.stringify(failureReport(mode, fixture, error), null, 2))
  };
};

const diagnostic = (error: unknown) =>
  error instanceof Error ? error.message.slice(0, 1000) : 'Unknown replay failure';

/** Example: failureReport(undefined, fixture, error) labels the default short pass. */
export function failureReport(mode: string | undefined, fixture: unknown, error: unknown) {
  // Recovery pairs the original failure with the write failure. Never walk arbitrary error graphs.
  const causes: unknown[] | undefined = error instanceof AggregateError ? error.errors.slice(0, 2) : undefined;
  return {
    message: diagnostic(error),
    errors: causes?.map((cause) => diagnostic(cause)),
    mode: mode ?? 'short',
    fixture,
    mismatch: error instanceof ReplayMismatch ? error : causes?.find((cause) => cause instanceof ReplayMismatch)
  };
}
