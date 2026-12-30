/** @file Check that restore diagnostics retain the scored image even if another pane requests a retry. */
import {expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {inspectRestoredGlyphs} from '../replay/four-pane/restore-evidence';
import {createRestoreRecorder} from '../replay/four-pane/restore-failure-evidence';
import {sampleEvidence} from '../replay/four-pane/sample-evidence';
import {missingGlyphEvidence, type SelectedGlyphEvidence} from '../replay/four-pane/selected-glyph';

const state = (label: string) =>
  [0, 1, 2, 3].map((pane) => ({
    uid: `pane-${pane}`,
    generation: 1,
    lines: [`${label}-${pane}`],
    cols: 32,
    rows: 8
  }));

function observation(label: string, reasons: readonly (string | null)[]) {
  const frames = state(label).map(({lines}) => ({
    png: Buffer.from(`raster-${lines[0]}`),
    screen: {x: 5, y: 7, width: 320, height: 80}
  }));
  const evidence = frames.map(({png}, pane): SelectedGlyphEvidence => {
    const reason = reasons.at(pane) ?? null;
    return {
      ...missingGlyphEvidence({pane, reason: 'unused'}),
      uid: `pane-${pane}`,
      generation: 1,
      reason,
      status: reason ? 'incomplete' : 'verified',
      frameSha256: createHash('sha256').update(png).digest('hex')
    };
  });
  return {frames, evidence};
}

async function inFolder(check: (folder: string) => Promise<void>) {
  const folder = await mkdtemp(path.join(tmpdir(), 'restore-capture-'));
  try {
    await check(folder);
  } finally {
    await rm(folder, {recursive: true, force: true});
  }
}

async function retainMismatch(
  retain: ReturnType<typeof createRestoreRecorder>,
  step: number,
  result: Awaited<ReturnType<typeof inspectRestoredGlyphs>>
) {
  if (!result.failure) throw new Error('Missing restore mismatch');
  await retain({
    step,
    before: state('before'),
    attempts: result.attempts,
    selected: result.evidence,
    failure: result.failure
  });
}

const moving = 'Buffer marker changed before raster comparison';

test('the first incomplete restore keeps the scored pane and the independently retried frame', async () => {
  await inFolder(async (folder) => {
    const retain = createRestoreRecorder(sampleEvidence(folder));
    const first = observation('scored', [moving, 'wrong glyph']);
    const retry = observation('retry', ['second mismatch']);
    const captures = [first, retry, observation('later', ['later failure'])];
    const ports = {
      sample: async () => state('retry'),
      capture: async () => {
        const capture = captures.shift();
        if (!capture) throw new Error('Unexpected diagnostic recapture');
        return capture;
      }
    };
    const before = state('before');
    const result = await inspectRestoredGlyphs({step: 6, before, after: state('scored')}, ports);
    expect(result.failure).toContain('wrong glyph');
    expect(result.failure).toContain('second mismatch');
    expect(captures).toHaveLength(1);
    expect(await readdir(folder)).toEqual([]);
    await retainMismatch(retain, 6, result);
    const directory = path.join(folder, 'first-incomplete-restore');
    const metadata = path.join(directory, 'metadata.json');
    const original = await readFile(metadata, 'utf8');
    const later = await inspectRestoredGlyphs({step: 12, before, after: state('later')}, ports);
    await retainMismatch(retain, 12, later);
    expect(await readFile(metadata, 'utf8')).toBe(original);
    const report = JSON.parse(original);
    expect(report).toMatchObject({step: 6, before, failure: result.failure});
    expect(report.attempts).toHaveLength(2);
    for (const [index, capture] of [first, retry].entries()) {
      const attempt = report.attempts[index];
      expect(attempt.state).toEqual(state(index === 0 ? 'scored' : 'retry'));
      expect(attempt.evidence).toEqual(capture.evidence);
      expect(attempt.selectedPanes).toEqual(index === 0 ? [1, 2, 3] : [0]);
      for (const [pane, frame] of capture.frames.entries()) {
        const saved = attempt.frames[pane];
        expect(saved).toMatchObject({pane, screen: frame.screen, sha256: capture.evidence[pane].frameSha256});
        expect(await readFile(path.join(directory, saved.file))).toEqual(frame.png);
      }
    }
    expect(JSON.stringify(report)).not.toContain('Buffer"');
  });
});

test('a recovered marker creates no diagnostic files', async () => {
  await inFolder(async (folder) => {
    let count = 0;
    const result = await inspectRestoredGlyphs(
      {step: 0, before: state('before'), after: state('first')},
      {
        sample: async () => state('retry'),
        capture: async () => (count++ === 0 ? observation('first', [moving]) : observation('retry', []))
      }
    );
    expect(result.failure).toBeNull();
    expect(await readdir(folder)).toEqual([]);
  });
});

test('a substituted capture cannot be published as the scored image', async () => {
  await inFolder(async (folder) => {
    const scored = observation('scored', ['wrong glyph']);
    const later = observation('later', []);
    const result = await inspectRestoredGlyphs(
      {step: 0, before: state('before'), after: state('scored')},
      {
        sample: async () => state('retry'),
        capture: async () => ({evidence: scored.evidence, frames: later.frames})
      }
    );
    if (!result.failure) throw new Error('Missing mismatch');
    const retain = createRestoreRecorder(sampleEvidence(folder));
    await expect(
      retain({
        step: 0,
        before: state('before'),
        attempts: result.attempts,
        selected: result.evidence,
        failure: result.failure
      })
    ).rejects.toThrow('Restore frame mismatch for pane 0 in attempt 0');
    expect(await readdir(folder)).toEqual([]);
  });
});
