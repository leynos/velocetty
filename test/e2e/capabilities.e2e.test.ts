/**
 * @file Run the Linux terminal matrix with the packaged executable supplied by CI.
 * The dedicated lane installs the pinned width tools before enabling this case.
 */
import {verifyScreens} from '../replay/pty-screens';
import {verifyFrames} from '../replay/vt-frames';
import {verifyCursor, verifyWidths, verifySamples} from '../replay/width-policy';
import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import {expect, test} from 'bun:test';
import {z} from 'zod';

const enabled = process.platform === 'linux' && process.env.RUN_E2E === '1' && process.env.RUN_CAPABILITIES === '1';

test.skipIf(!enabled)(
  'the packaged terminal matches the live width and VT checkpoints',
  async () => {
    const {CAPABILITY_OUTPUT, CAPABILITY_BINARY, CAPABILITY_REVISION} = z
      .object({
        CAPABILITY_OUTPUT: z.string().min(1),
        CAPABILITY_BINARY: z.string().min(1),
        CAPABILITY_REVISION: z.enum(['5.3', '5.5', '6.0'])
      })
      .parse(process.env);
    await promisify(execFile)(
      'python3',
      [
        'test/replay/bounded_xvfb.py',
        '240',
        process.execPath,
        'test/replay/capabilities.ts',
        CAPABILITY_OUTPUT,
        'packaged',
        CAPABILITY_BINARY,
        CAPABILITY_REVISION
      ],
      // Blessed suppresses cursor resets under inherited colour preferences.
      // Only the width detector should clear them in the seeded measure script.
      {env: {...process.env, WAYLAND_DISPLAY: '', NO_COLOR: '1', CLICOLOR: '0'}}
    );
    const read = (name: string) => Bun.file(path.join(CAPABILITY_OUTPUT, `${name}.json`)).json();
    expect(await read('runtime')).toMatchObject({revision: CAPABILITY_REVISION, unicode: '11'});
    verifyScreens(CAPABILITY_REVISION, await read('screens'));
    verifyFrames(await read('frames'));
    verifyCursor(CAPABILITY_REVISION, await read('cursor'));
    verifyWidths(CAPABILITY_REVISION, await read('widths'));
    verifySamples(CAPABILITY_REVISION, await read('samples'));
  },
  260_000
);
