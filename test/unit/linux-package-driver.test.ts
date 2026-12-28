/** @file Exercise the native packaging command in isolated staging trees without downloading nFPM. */
import {expect, test} from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {z} from 'zod';
import {version} from '../../app/package.json';

const packageSource = z.object({
  src: z.string(),
  dst: z.string().optional(),
  type: z.string().optional(),
  expand: z.boolean().optional(),
  file_info: z.object({owner: z.string(), group: z.string(), mode: z.number()}).optional()
});
const manifestSchema = z.object({contents: z.array(packageSource)});
const linuxTest = test.skipIf(process.platform !== 'linux');
const script = path.resolve('bin/package-linux.ts');
const stub = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "GitVersion: 2.49.0"; exit 0; fi
printf '%s %s %s %s %s\\n' "$PACKAGE_ARCH" "$PACKAGE_VERSION" "$PACKAGE_STAGE" "$PACKAGE_SANDBOX_HELPER" "$*" >> calls
if [ "$1" = "package" ]; then
  [ -f "$PACKAGE_SANDBOX_HELPER" ] || exit 78
  [ -f "$PACKAGE_STAGE/hyper" ] || exit 79
  [ "$(/usr/bin/stat -c %a "$PACKAGE_STAGE")" = 755 ] || exit 81
  [ ! -e "$PACKAGE_STAGE/chrome-sandbox" ] || exit 80
  printf '%s\\n' "$PACKAGE_STAGE" >> stages
fi
[ "$5" != "$FAIL_FORMAT" ] || exit 1
: > "$7"
`;

function stage(root: string, directory: string, electron: number, bun = electron) {
  const staged = path.join(root, 'dist', directory);
  mkdirSync(path.join(staged, 'resources/bin'), {recursive: true});
  const header = new Uint8Array(20);
  header.set([127, 69, 76, 70, 2, 1]);
  header[18] = electron;
  writeFileSync(path.join(staged, 'hyper'), header);
  header[18] = bun;
  writeFileSync(path.join(staged, 'resources/bin/bun'), header);
  header[18] = electron;
  writeFileSync(path.join(staged, 'chrome-sandbox'), header, {mode: 0o755});
}

function withFixture(check: (root: string) => void) {
  const root = mkdtempSync(path.join(tmpdir(), 'linux-package-'));
  try {
    mkdirSync(path.join(root, 'app'));
    symlinkSync(path.resolve('app/static'), path.join(root, 'app/static'));
    symlinkSync(path.resolve('build'), path.join(root, 'build'));
    mkdirSync(path.join(root, 'target/bin'), {recursive: true});
    writeFileSync(path.join(root, 'nfpm'), '#!/bin/sh\nexit 77\n', {mode: 0o755});
    writeFileSync(path.join(root, 'target/bin/nfpm'), stub, {mode: 0o755});
    check(root);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

function run(cwd: string, arch: string, failFormat = '', weeklyTag?: string) {
  const args = [process.execPath, script, arch];
  if (weeklyTag !== undefined) args.push(weeklyTag);
  return Bun.spawnSync(args, {
    cwd,
    env: {...process.env, PATH: cwd, FAIL_FORMAT: failFormat}
  });
}

linuxTest('passes the weekly tag through to RPM metadata only', () => {
  withFixture((root) => {
    stage(root, 'linux-unpacked', 62);
    const tag = 'weekly-2026-12-21';
    const result = run(root, 'x64', '', tag);
    expect(result.exitCode).toBe(0);
    const calls = readFileSync(path.join(root, 'calls'), 'utf8').trim().split('\n');
    expect(calls.map((call) => call.split(' ').slice(0, 2))).toEqual([
      ['amd64', version],
      ['amd64', '4.0.0~weekly.20261221']
    ]);
    expect(calls[0]).toContain(`-t dist/Hyper-${version}-x64.deb`);
    expect(calls[1]).toContain('-t dist/Hyper-4.0.0~weekly.20261221-x64.rpm');
  });
});

for (const [label, arch, directory] of [
  ['x64', 'amd64', 'linux-unpacked'],
  ['arm64', 'arm64', 'linux-arm64-unpacked']
] as const) {
  linuxTest(`packages the ${label} tree, even alongside another architecture`, () => {
    withFixture((root) => {
      stage(root, 'linux-arm64-unpacked', 183);
      stage(root, 'linux-unpacked', 62);
      const result = run(root, label);
      expect(result.exitCode).toBe(0);
      const config = `dist/nfpm-${label}.yaml`;
      const yaml = readFileSync(path.join(root, config), 'utf8');
      expect(yaml).toContain('mode: 04755');
      const manifest = manifestSchema.parse(Bun.YAML.parse(yaml));
      const sandboxEntries = manifest.contents.filter(({file_info}) => file_info !== undefined);
      expect(sandboxEntries).toEqual([
        {
          src: '${PACKAGE_SANDBOX_HELPER}',
          dst: '/opt/Hyper/chrome-sandbox',
          expand: true,
          file_info: {owner: 'root', group: 'root', mode: 4755}
        }
      ]);
      const tree = manifest.contents.find(({type}) => type === 'tree');
      expect(tree?.src).toMatch(new RegExp(`^dist/nfpm-${label}-`));
      expect(tree?.src).not.toBe(`dist/${directory}/`);
      // The stub records calls but does not open icons or the desktop entry.
      for (const {src, type} of manifest.contents) {
        if (src === '${PACKAGE_SANDBOX_HELPER}') {
          expect(existsSync(path.join(root, 'dist', directory, 'chrome-sandbox'))).toBe(true);
        } else if (type !== 'symlink' && type !== 'tree') {
          expect(existsSync(path.join(root, src)), src).toBe(true);
        }
      }
      const calls = readFileSync(path.join(root, 'calls'), 'utf8').trim().split('\n');
      const packageStage = readFileSync(path.join(root, 'stages'), 'utf8').trim().split('\n')[0];
      expect(packageStage).toMatch(new RegExp(`^dist/nfpm-${label}-`));
      expect(existsSync(path.join(root, packageStage))).toBe(false);
      const expected = ['deb', 'rpm'].map((format) => {
        const target = `dist/Hyper-${version}-${label}.${format}`;
        expect(existsSync(path.join(root, target))).toBe(true);
        return `${arch} ${version} ${packageStage} dist/${directory}/chrome-sandbox package -f ${config} -p ${format} -t ${target}`;
      });
      expect(calls).toEqual(expected);
      const sourceHelper = path.join(root, 'dist', directory, 'chrome-sandbox');
      expect(statSync(sourceHelper).mode & 0o7777).toBe(0o755);
    });
  });
}

linuxTest('packages a clean Arm64 tree and propagates nFPM failure immediately', () => {
  withFixture((root) => {
    stage(root, 'linux-arm64-unpacked', 183);
    const result = run(root, 'arm64', 'deb');
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain(`nFPM failed to create dist/Hyper-${version}-arm64.deb`);
    expect(readFileSync(path.join(root, 'calls'), 'utf8')).not.toContain('-p rpm');
  });
});

linuxTest('rejects mixed or foreign binaries and reports missing nFPM', () => {
  withFixture((root) => {
    stage(root, 'linux-unpacked', 62, 183);
    expect(run(root, 'x64').stderr.toString()).toContain('architectures differ');
    stage(root, 'linux-unpacked', 183);
    expect(run(root, 'x64').stderr.toString()).toContain('does not match');
    stage(root, 'linux-unpacked', 62);
    const installed = path.join(root, 'target/bin/nfpm');
    writeFileSync(installed, stub.replace('2.49.0', '2.48.0'));
    expect(run(root, 'x64').stderr.toString()).toContain('Expected nFPM 2.49.0');
    rmSync(installed);
    expect(run(root, 'x64').stderr.toString()).toContain('Missing nFPM');
    expect(existsSync(path.join(root, 'calls'))).toBe(false);
  });
});

linuxTest('rejects a missing or symbolic staged sandbox helper', () => {
  for (const kind of ['missing', 'symbolic'] as const) {
    withFixture((root) => {
      stage(root, 'linux-unpacked', 62);
      const helper = path.join(root, 'dist/linux-unpacked/chrome-sandbox');
      if (kind === 'missing') rmSync(helper);
      else {
        rmSync(helper);
        symlinkSync('hyper', helper);
      }
      const result = run(root, 'x64');
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain('staged Chromium sandbox helper');
      expect(existsSync(path.join(root, 'calls'))).toBe(false);
    });
  }
});

linuxTest('checks the native runtime behind the executable WSLg launcher', () => {
  withFixture((root) => {
    stage(root, 'linux-unpacked', 62);
    const entry = path.join(root, 'dist/linux-unpacked/hyper');
    const runtime = `${entry}-electron`;
    const launcher = '#!/usr/bin/env bash\nexec hyper-electron "$@"\n';
    writeFileSync(runtime, readFileSync(entry), {mode: 0o755});
    writeFileSync(entry, launcher);
    const bin = path.join(root, 'dist/linux-unpacked/resources/bin');
    writeFileSync(path.join(bin, 'hyper-launch'), launcher);
    for (const helper of ['hyper-ozone.mjs', 'hyper-start.mjs']) writeFileSync(path.join(bin, helper), 'export {};');
    expect(run(root, 'x64').exitCode).not.toBe(0);
    chmodSync(entry, 0o755);
    expect(run(root, 'x64').exitCode).toBe(0);
    function expectRefusal(reason: string) {
      const result = run(root, 'x64');
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain(reason);
    }
    writeFileSync(entry, `${launcher}# changed`);
    expectRefusal('Unexpected Linux launcher');
    writeFileSync(entry, launcher);
    chmodSync(runtime, 0o644);
    expectRefusal('hyper-electron');
    chmodSync(runtime, 0o755);
    const ozone = path.join(bin, 'hyper-ozone.mjs');
    rmSync(ozone);
    expectRefusal('hyper-ozone.mjs');
    writeFileSync(ozone, 'export {};');
    const foreign = readFileSync(runtime);
    foreign[18] = 183;
    writeFileSync(runtime, foreign);
    expect(run(root, 'x64').stderr.toString()).toContain('architectures differ');
    rmSync(path.join(bin, 'hyper-start.mjs'));
    expect(run(root, 'x64').stderr.toString()).toContain('hyper-start.mjs');
  });
});

linuxTest('packages every desktop icon from repository PNGs without a bundled converter', () => {
  const manifest = manifestSchema.parse(Bun.YAML.parse(readFileSync('build/linux/nfpm.yaml', 'utf8')));
  const sizes = manifest.contents
    .filter(({src}) => src.endsWith('.png'))
    .map(({src}) => {
      expect(src).toMatch(/^(?:build\/linux\/icons|app\/static)\//);
      const bytes = readFileSync(src);
      expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(bytes.readUInt32BE(16)).toBe(bytes.readUInt32BE(20));
      return bytes.readUInt32BE(16);
    });
  expect(sizes.toSorted((a, b) => a - b)).toEqual([16, 32, 48, 64, 96, 128, 256, 512, 1024]);
});
