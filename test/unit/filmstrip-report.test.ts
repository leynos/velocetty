/**
 * @file Test filmstrip persistence and reporting through injected ports.
 * These tests exercise the adapters and cycle coordinator without writing to
 * disk or launching Electron; their production consumers are synchronized.ts.
 */
import {expect, test} from 'bun:test';
import {expectedCheckpoints, type Picture} from '../replay/filmstrip';
import {persistFilmstripFrames, persistJsonReport, type CapturedFrame} from '../replay/filmstrip-persistence';
import {finishFilmstripCycle} from '../replay/filmstrip-report';

function captures(): CapturedFrame[] {
  return expectedCheckpoints.map((text, index) => ({
    hash: `hash-${index}`,
    captureStartedAtMs: index * 10,
    captureCompletedAtMs: index * 10 + 1,
    deadlineAtMs: 1000,
    finalFrameObserved: index === expectedCheckpoints.length - 1,
    text,
    png: Buffer.from(`png-${index}`)
  }));
}

function persistedPictures(hashes: string): (Picture & {file: string; text: string})[] {
  return [...hashes].map((hash, index) => {
    const text = expectedCheckpoints.at(index);
    if (text === undefined) throw new Error(`Missing parser fixture ${index}`);
    return {
      hash,
      captureStartedAtMs: index * 10,
      captureCompletedAtMs: index * 10 + 1,
      deadlineAtMs: 1000,
      finalFrameObserved: index === 3,
      file: `frame-${index}.png`,
      text
    };
  });
}

test('frame persistence writes four PNG buffers and returns stable file metadata', async () => {
  const writes: Array<{file: string; content: Buffer}> = [];
  const frames = await persistFilmstripFrames('/run/3-control', captures(), async (file, content) => {
    writes.push({file, content});
  });

  expect(writes.map(({file}) => file)).toEqual([
    '/run/3-control-a.png',
    '/run/3-control-clear.png',
    '/run/3-control-partial.png',
    '/run/3-control-b.png'
  ]);
  expect(writes.map(({content}) => content.toString())).toEqual(['png-0', 'png-1', 'png-2', 'png-3']);
  expect(frames.map(({file}) => file)).toEqual([
    '3-control-a.png',
    '3-control-clear.png',
    '3-control-partial.png',
    '3-control-b.png'
  ]);
  expect(frames.every((frame) => !('png' in frame))).toBe(true);
});

test('JSON persistence sends the complete report through the text writer port', async () => {
  const writes: Array<{file: string; content: string}> = [];
  const report = {mode: 'resize', frames: ['a', 'b'], elapsedMs: 240};

  await persistJsonReport('/run/3.json', report, async (file, content) => {
    writes.push({file, content});
  });

  expect(writes).toEqual([{file: '/run/3.json', content: JSON.stringify(report)}]);
});

test('cycle completion writes evidence before validating and emitting the report', async () => {
  const events: string[] = [];
  const control = persistedPictures('ACPB');
  const synchronized = persistedPictures('AAAB');
  const result = await finishFilmstripCycle(
    {
      reportFile: '/run/3.json',
      report: {mode: 'initial', control, synchronized},
      mode: 'initial',
      control,
      synchronized,
      revision: '6.0'
    },
    {
      writeJson: async (file) => {
        events.push(`write:${file}`);
      },
      report: (mode, comparison) => {
        events.push(`report:${mode}:${comparison.exposed}`);
      }
    }
  );

  expect(result).toMatchObject({exposed: false, intermediate: false, finalFrameObserved: true});
  expect(events).toEqual(['write:/run/3.json', 'report:initial:false']);
});

function exposedCycle(
  revision: '5.5' | '6.0',
  synchronized = persistedPictures('ACPB'),
  control = persistedPictures('ACPB')
) {
  return finishFilmstripCycle(
    {
      reportFile: 'unused.json',
      report: {},
      mode: 'initial',
      control,
      synchronized,
      revision
    },
    {writeJson: async () => {}, report: () => {}}
  );
}

test('the report rejects exposed frames only on xterm 6', async () => {
  await expect(exposedCycle('6.0')).rejects.toThrow('Partial frame visible');
  await expect(exposedCycle('5.5')).resolves.toMatchObject({exposed: true});
});

test('the report rejects parser mismatches before comparing pixels', async () => {
  const synchronized = persistedPictures('AAAB');
  synchronized[2].text = 'missing';
  await expect(exposedCycle('6.0', synchronized)).rejects.toThrow('frame-2.png');
});

test('the report checks control text even when synchronized text matches', async () => {
  const control = persistedPictures('ACPB');
  control[1].text = 'missing';
  await expect(exposedCycle('6.0', persistedPictures('AAAB'), control)).rejects.toThrow('frame-1.png');
});
