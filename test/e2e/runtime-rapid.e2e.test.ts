/**
 * @file Exercise rapid-cli through a real hidden terminal in the Linux fast lane.
 * Check its persisted PNGs independently so a stale or misdirected report
 * cannot stand in for the PTY redraw observed by rapid-run.
 */
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {expect, test} from 'bun:test';
import {z} from 'zod';

const rapidTest = process.env.RUN_E2E === '1' && process.platform === 'linux' ? test : test.skip;

rapidTest(
  'the rapid CLI restores hidden PTY output and records matching frames',
  async () => {
    const root = path.resolve('dist/tmp/root/test');
    await mkdir(root, {recursive: true});
    const destination = await mkdtemp(path.join(root, 'rapid-'));
    await promisify(execFile)(
      'python3',
      [
        'test/replay/bounded_xvfb.py',
        '115',
        process.execPath,
        'test/runtime-smoke/rapid-cli.ts',
        destination,
        'hidden'
      ],
      {env: {...process.env, WAYLAND_DISPLAY: ''}}
    );
    const read = (name: string) => readFile(path.join(destination, name));
    const reportBytes = await read('rapid-report.json');
    const deliveryActivity = z.object({before: z.literal(false), after: z.literal(false)});
    const report = z
      .object({
        mode: z.literal('hidden'),
        presentation: z.object({deliveryActivity}),
        comparison: z.object({
          cellStateMatch: z.literal(true),
          imageMatch: z.literal(true),
          referenceImageSha256: z.string(),
          observedImageSha256: z.string()
        })
      })
      .parse(JSON.parse(reportBytes.toString()));
    const digest = async (name: string) =>
      createHash('sha256')
        .update(await read(name))
        .digest('hex');
    const [before, reference, observed] = await Promise.all(
      ['rapid-start.png', 'rapid-reference.png', 'rapid-observed.png'].map((name) => digest(name))
    );
    expect(reference).toBe(report.comparison.referenceImageSha256);
    expect(observed).toBe(report.comparison.observedImageSha256);
    expect(observed).toBe(reference);
    expect(observed).not.toBe(before);
  },
  130_000
);
