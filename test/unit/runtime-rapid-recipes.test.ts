/**
 * @file Check the documented rapid-trial loops and the `rapid-cli.ts` failure path.
 * Simulated shell tools prove that the developer-guide recipes stop at the
 * first failed mode; a subprocess preload then rejects `runRapidReplay` to
 * verify the CLI reports failure without launching Electron.
 */
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync, rmSync, readFileSync} from 'node:fs';
import {expect, test} from 'bun:test';

function recipe(guide: string, needle = 'exec bun --no-install test/runtime-smoke/rapid-cli.ts') {
  const markdown = readFileSync(`docs/${guide}.md`, 'utf8');
  const block = markdown
    .split('```bash\n')
    .slice(1)
    .map((part) => part.split('```')[0])
    .find((code) => code.includes(needle));
  if (!block) throw new Error(`Missing smoke recipe in ${guide}`);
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

for (const guide of ['developers-guide', 'xterm-runtime-smoke']) {
  test.skipIf(process.platform === 'win32')(`${guide} preserves each desktop smoke failure`, () => {
    const script = recipe(guide, 'test/runtime-smoke/packaged.ts');
    // Exercise the complete command block without installing packages or opening Electron.
    const shell = `
      bun() { return 0; }
      cp() { return 0; }
      mktemp() { echo profile; }
      timeout() { echo "$1"; [[ "$1" != "$FAIL" ]]; }
    `;
    for (const failure of ['150', '135', 'none']) {
      const root = mkdtempSync(path.join(tmpdir(), 'runtime-smoke-'));
      try {
        const result = Bun.spawnSync(['bash', '-c', shell + script], {
          cwd: root,
          env: {...process.env, FAIL: failure}
        });
        expect(result.stdout.toString().trim().split('\n')).toEqual(failure === '150' ? ['150'] : ['150', '135']);
        expect(result.exitCode).toBe(failure === 'none' ? 0 : 1);
      } finally {
        rmSync(root, {recursive: true, force: true});
      }
    }
  });
}

for (const guide of ['developers-guide', 'baud-to-the-bone-baseline']) {
  test.skipIf(process.platform === 'win32')(`${guide} stops after each failed baseline command`, () => {
    const block = recipe(guide, '"$REPORT/short"');
    const commands = guide === 'developers-guide' ? ['130', '800', 'offline'] : ['130', '800'];
    const shell = `
      readonly REPORT
      python3() { echo "$2"; [[ "$2" != "$FAIL" ]]; }
      unshare() { echo offline; [[ "$FAIL" != offline ]]; }
    `;
    for (const failure of [...commands, 'none', 'missing']) {
      const result = Bun.spawnSync(['bash', '-c', shell + block], {
        env: {...process.env, REPORT: failure === 'missing' ? '' : '/fixture/report', FAIL: failure}
      });
      const count = failure === 'none' ? commands.length : commands.indexOf(failure) + 1;
      expect(result.stdout.toString().trim()).toBe(commands.slice(0, count).join('\n'));
      expect(result.exitCode === 0).toBe(failure === 'none');
    }
  });
}
