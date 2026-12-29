/**
 * @file Verify the replay font rules against an RGB subpixel request.
 * Exercise Fontconfig directly so a host default cannot silently tint the
 * edges of otherwise identical glyphs on a virtual display.
 */
import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import path from 'node:path';

test.skipIf(process.platform !== 'linux' || !Bun.which('fc-match'))(
  'virtual replay disables host subpixel colouring',
  () => {
    const rgba = execFileSync('fc-match', ['-f', '%{rgba}', 'DejaVu Sans Mono:rgba=rgb'], {
      encoding: 'utf8',
      env: {...process.env, FONTCONFIG_FILE: path.resolve('test/replay/fonts.conf')}
    });
    // Fontconfig exposes FC_RGBA_NONE as the integer 5 in formatted output.
    expect(rgba).toBe('5');
  }
);
