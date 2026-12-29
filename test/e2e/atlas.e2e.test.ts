/**
 * @file Exercise the actual packaged WebGL atlas and independent fallback.
 * The release qualification runner supplies a package, fonts and Xvfb.
 * See docs/glyph-atlas-probe.md for the short and stress gate commands.
 */
import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {promisify} from 'node:util';
import {expect, test} from 'bun:test';
import {z} from 'zod';
import {digest} from '../replay/digest';

const rowWidths = z.array(z.number());
const frame = z.object({
  hash: z.string(),
  widths: z.array(rowWidths).nonempty(),
  cursor: z.tuple([z.number(), z.number()])
});
const sample = z.object({initial: frame, current: frame, forced: z.boolean()});
const {RUN_E2E, ATLAS_APP, ATLAS_STRESS} = process.env;
const parameters = z.object({
  ATLAS_APP: z.string().min(1),
  ATLAS_OUTPUT: z.string().min(1),
  ATLAS_REVISION: z.enum(['5.3', '5.5', '6.0'])
});
const mounted = RUN_E2E === '1' && (ATLAS_APP || ATLAS_STRESS === '1') ? test : test.skip;

mounted(
  'the packaged atlas restores pixels, cell widths and cursor after every turnover',
  async () => {
    const {ATLAS_APP: executable, ATLAS_OUTPUT, ATLAS_REVISION} = parameters.parse(process.env);
    const stress = ATLAS_STRESS === '1';
    const command = ['test/replay/atlas.ts', ATLAS_OUTPUT, 'packaged', executable, 'webgl', ATLAS_REVISION];
    if (stress) command.push('--stress');
    await promisify(execFile)(process.execPath, command, {timeout: 180_000});
    const cycles = stress ? 10 : 2;
    for (let index = 0; index < cycles; index++) {
      const path = `${ATLAS_OUTPUT}/${index}`;
      const observed = sample.parse(JSON.parse(await readFile(`${path}.json`, 'utf8')));
      expect(observed.current).toEqual(observed.initial);
      expect(observed.forced).toBe(index % 2 === 1);
      expect(digest(await readFile(`${path}.png`))).toBe(observed.initial.hash);
    }
    const reference = await readFile(`${ATLAS_OUTPUT}-fallback-reference/reference-glyphs.png`);
    for (const name of ['fallback', 'fallback-return']) {
      expect(await readFile(`${ATLAS_OUTPUT}/${name}-glyphs.png`)).toEqual(reference);
    }
  },
  190_000
);
