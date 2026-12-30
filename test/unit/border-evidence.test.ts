/** @file Verify delayed-wrap evidence writer files and presentation status. */
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {expect, test} from 'bun:test';
import {z} from 'zod';
import type {Page} from 'playwright';
import {fileBorderEvidenceWriter, type BorderDifferenceInput, type BorderTrialRecord} from '../replay/border-evidence';
import {borderTrace} from '../replay/border-trace';

const trialSchema = z.object({
  cols: z.number(),
  rows: z.number(),
  region: z.boolean(),
  wrap: z.boolean(),
  action: z.enum(['print', 'return', 'left', 'erase'])
});
const checkpointSchema = z.object({
  x: z.number(),
  y: z.number(),
  wrapped: z.boolean(),
  wraparoundMode: z.boolean(),
  base: z.number(),
  marker: z.number(),
  guards: z.array(z.string()),
  viewport: z.array(z.string()),
  scrollback: z.array(z.string())
});
const traceStepSchema = z.object({name: z.string(), input: z.string(), expected: checkpointSchema});
const recordSchema = z.object({
  trial: trialSchema,
  trace: z.array(traceStepSchema),
  observed: z.array(checkpointSchema)
});
const differenceSchema = z.object({backend: z.string(), ...recordSchema.shape});
const presentationSchema = z.object({presentation: z.enum(['two-frames', 'unverified'])});
const reportSchema = z.object({backend: z.string(), passes: z.number(), trials: z.array(recordSchema)});

function evidencePage(presented: boolean, events: string[]): BorderDifferenceInput['page'] {
  const page = {
    waitForFunction: async (present: () => Promise<boolean>) => {
      if (!presented) throw new Error('presentation timeout');
      const previous = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
      try {
        Object.defineProperty(globalThis, 'requestAnimationFrame', {
          configurable: true,
          value: (callback: FrameRequestCallback) =>
            queueMicrotask(() => {
              events.push('frame');
              callback(0);
            })
        });
        await present();
      } finally {
        if (previous) Object.defineProperty(globalThis, 'requestAnimationFrame', previous);
        else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
      }
      return {dispose: async () => {}};
    },
    screenshot: async ({path: screenshotPath}: {path: string}) => {
      events.push('capture');
      await writeFile(screenshotPath, 'screenshot');
      return Buffer.from('screenshot');
    }
  };
  return z.custom<Pick<Page, 'screenshot' | 'waitForFunction'>>((value) => value === page).parse(page);
}

function makeRecord(): BorderTrialRecord {
  const trial = {cols: 80, rows: 24, region: false, wrap: true, action: 'print'} as const;
  const trace = borderTrace(trial);
  return {trial, trace, observed: trace.map(({expected}) => expected)};
}

async function readJson<T>(filePath: string, schema: z.ZodType<T>): Promise<T> {
  const contents = await readFile(filePath, 'utf8');
  const parsed: unknown = JSON.parse(contents);
  return schema.parse(parsed);
}

async function readText(filePath: string): Promise<string> {
  return readFile(filePath, 'utf8');
}

test('file evidence writer persists the trial, presentation status, screenshot and report', async () => {
  const destination = await mkdtemp(path.join(tmpdir(), 'velocetty-border-evidence-'));
  try {
    const record = makeRecord();
    const verified = path.join(destination, 'verified');
    const unverified = path.join(destination, 'unverified');
    const reportPath = path.join(destination, 'report');
    await Promise.all([verified, unverified, reportPath].map((directory) => mkdir(directory)));

    for (const [directory, presented] of [
      [verified, true],
      [unverified, false]
    ] as const) {
      const events: string[] = [];
      await fileBorderEvidenceWriter.difference({
        destination: directory,
        backend: 'DOM',
        page: evidencePage(presented, events),
        record
      });
      expect(events).toEqual(presented ? ['frame', 'frame', 'capture'] : ['capture']);
      const expectedDifference = differenceSchema.parse({
        backend: 'DOM',
        trial: record.trial,
        trace: record.trace,
        observed: record.observed
      });
      expect(await readJson(path.join(directory, 'difference.json'), differenceSchema)).toEqual(expectedDifference);
      expect(await readJson(path.join(directory, 'difference-presentation.json'), presentationSchema)).toEqual({
        presentation: presented ? 'two-frames' : 'unverified'
      });
      expect(await readText(path.join(directory, 'difference.png'))).toBe('screenshot');
    }

    await fileBorderEvidenceWriter.report({
      destination: reportPath,
      backend: 'DOM',
      passes: 2,
      trials: [record]
    });
    const expectedReport = reportSchema.parse({
      backend: 'DOM',
      passes: 2,
      trials: [record]
    });
    expect(await readJson(path.join(reportPath, 'border.json'), reportSchema)).toEqual(expectedReport);
  } finally {
    await rm(destination, {recursive: true, force: true});
  }
});
