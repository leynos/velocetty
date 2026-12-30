/** @file Run the Windows CI shell checks against native and mismatched package fixtures. */
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

import {expect, test} from 'bun:test';
import {z} from 'zod';

const workflow = readFileSync(path.join(import.meta.dir, '../../.github/workflows/nodejs.yml'), 'utf8');
const step = z.object({name: z.string(), run: z.string().optional(), if: z.string().optional()});
const buildJob = z.object({steps: z.array(step)});
const schema = z.object({jobs: z.object({build: buildJob})});
const {steps} = schema.parse(Bun.YAML.parse(workflow)).jobs.build;

/** Extract the script only when the intended Windows lane would run it. */
const script = (name: string, condition = "runner.os == 'Windows'") => {
  const match = steps.find((candidate) => candidate.name === name);
  if (!match?.run || match.if !== condition) throw new Error(`Missing workflow check: ${name}`);
  return match.run;
};

// The Windows runners use Git Bash. Exercise the same Bash 4+ syntax on Linux
// without depending on the local Node, Bun or macOS system Bash versions.
const shellTest = test.skipIf(process.platform !== 'linux');
const run = (cwd: string, arch: string, body: string) =>
  spawnSync('bash', ['-eo', 'pipefail', '-c', body], {
    cwd,
    env: {...process.env, RUNNER_ARCH: arch.toUpperCase(), GITHUB_ENV: 'snapshot.env'}
  }).status;

const probe = (name: 'node' | 'bun', value: string) =>
  `${name}() { [[ $# == 2 && $1 == -p && $2 == process.arch ]] || return 2; echo ${value}; }`;

for (const [arch, foreign, bundle] of [
  ['arm64', 'x64', 'win-arm64-unpacked'],
  ['x64', 'arm64', 'win-unpacked']
] as const) {
  shellTest(`Windows ${arch} requires both native runtimes`, () => {
    const verify = script('Verify native Windows runtimes');
    const check = (node: string, bun: string) =>
      run(process.cwd(), arch, [probe('node', node), probe('bun', bun), verify].join('\n'));
    expect(check(arch, arch)).toBe(0);
    expect(check(arch, foreign)).toBe(1);
    expect(check(foreign, arch)).toBe(1);
  });

  shellTest(`Windows ${arch} requires one native bundle and one installer`, () => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'windows-package-'));
    const verify = script('Check native Windows package before upload');
    try {
      const dist = path.join(cwd, 'dist');
      mkdirSync(path.join(dist, bundle), {recursive: true});
      writeFileSync(path.join(dist, bundle, 'Hyper.exe'), '');
      expect(run(cwd, arch, verify)).toBe(1);
      writeFileSync(path.join(dist, 'setup.exe'), '');
      expect(run(cwd, arch, verify)).toBe(0);
      expect(run(cwd, foreign, verify)).toBe(1);
      writeFileSync(path.join(dist, 'extra.exe'), '');
      expect(run(cwd, arch, verify)).toBe(1);
      rmSync(path.join(dist, 'extra.exe'));
      mkdirSync(path.join(dist, 'win-extra-unpacked'));
      writeFileSync(path.join(dist, 'win-extra-unpacked', 'Hyper.exe'), '');
      expect(run(cwd, arch, verify)).toBe(1);
    } finally {
      rmSync(cwd, {recursive: true, force: true});
    }
  });
}

shellTest('only the Windows arm64 lane disables both snapshot stages', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'windows-snapshot-'));
  try {
    const disable = script('Disable snapshots on Windows arm64', "matrix.os == 'windows-11-arm'");
    expect(run(cwd, 'arm64', disable)).toBe(0);
    const lines = readFileSync(path.join(cwd, 'snapshot.env'), 'utf8').trim().split('\n');
    expect(lines).toContain('SKIP_V8_SNAPSHOT=1');
    expect(lines).toContain('SKIP_V8_SNAPSHOT_COPY=1');
  } finally {
    rmSync(cwd, {recursive: true, force: true});
  }
});
