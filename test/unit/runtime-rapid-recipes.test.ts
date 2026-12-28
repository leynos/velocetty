/** @file Exercise the documented trial loops with a simulated runner and no Electron launches. */
import {readFileSync} from 'node:fs';
import {expect, test} from 'bun:test';

function recipe(guide: string) {
  const markdown = readFileSync(`docs/${guide}.md`, 'utf8');
  const block = markdown
    .split('```bash\n')
    .slice(1)
    .map((part) => part.split('```')[0])
    .find((code) => code.includes('exec bun --no-install test/runtime-smoke/rapid-cli.ts'));
  if (!block) throw new Error(`Missing rapid replay recipe in ${guide}`);
  return block;
}

const stub = `
readonly OUT
nice() { shift 2; "$@"; }
python3() { printf '%s\\n' "\${!#}" >&3; [[ "\${!#}" != "$FAIL" ]]; }
exec 3>&1
`;

for (const [guide, repeats] of [
  ['developers-guide', 1],
  ['xterm-runtime-smoke', 2]
] as const) {
  test.skipIf(process.platform === 'win32')(`${guide} stops on the first failed rapid trial`, () => {
    const command = stub + recipe(guide);
    const missing = Bun.spawnSync(['bash', '-c', command], {env: {...process.env, OUT: ''}});
    expect(missing.exitCode).not.toBe(0);
    expect(missing.stderr.toString()).toContain('Set OUT');
    const modes = ['visible', 'hidden', 'minimized', 'over-pool'];
    for (const failure of [...modes, 'none']) {
      const output = Bun.spawnSync(['bash', '-c', command], {
        env: {...process.env, OUT: 'dist/tmp/rapid-recipes', FAIL: failure}
      });
      const observed = output.stdout.toString().trim().split('\n');
      expect(output.exitCode).toBe(failure === 'none' ? 0 : 1);
      expect(observed).toEqual(
        failure === 'none'
          ? Array.from({length: repeats}, () => modes).flat()
          : modes.slice(0, modes.indexOf(failure) + 1)
      );
    }
  });
}

test('rapid-cli exits unsuccessfully when the Electron trial rejects', () => {
  const result = Bun.spawnSync([
    process.execPath,
    '--no-install',
    '--preload',
    './test/unit/rapid-cli-failure-preload.ts',
    'test/runtime-smoke/rapid-cli.ts',
    'dist/tmp/rapid-cli-rejection',
    'hidden'
  ]);
  expect(result.stderr.toString()).toContain('Injected rapid trial rejection');
  expect(result.exitCode).toBe(1);
});
