/**
 * @file Fixture tests for `scripts/check-proof-freshness.mjs`.
 *
 * The checker decides whether a stale or hand-edited generated artefact fails
 * the gate, and it must leave the committed copy in place afterwards. Each
 * case runs the real script in a temporary repository whose generator is a
 * stub, so the comparison and the restore are exercised end to end.
 */
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

import {expect, test} from 'bun:test';
import {z} from 'zod';

const REPOSITORY_ROOT = path.join(import.meta.dir, '..', '..');
const CHECKER = path.join(REPOSITORY_ROOT, 'scripts', 'check-proof-freshness.mjs');

/** A repository-shaped directory the checker runs inside. */
type Fixture = Readonly<{
  readonly root: string;
  readonly generatedPath: string;
  readonly committedText: string;
  readonly remove: () => void;
}>;

/** The one artefact every fixture lists. */
const SOURCE = 'shared/example.ts';
const GENERATED = 'shared/example.dfy.gen';

/**
 * Builds a fixture whose generator is a real module writing a chosen value.
 *
 * The checker shells out to `bun bin/generate-dafny.mjs`; the fixture supplies
 * that module, which copies `stub-output.txt` over the artefact and leaves a
 * marker. No executable stub is needed, so the same fixture runs on every
 * platform.
 */
const createFixture = (committedText: string, generatedText: string): Fixture => {
  const root = mkdtempSync(path.join(tmpdir(), 'velocetty-freshness-'));
  mkdirSync(path.join(root, 'shared'), {recursive: true});
  mkdirSync(path.join(root, 'bin'), {recursive: true});
  writeFileSync(path.join(root, 'LemmaScript-files.txt'), `${SOURCE}\n`, 'utf8');
  writeFileSync(path.join(root, GENERATED), committedText, 'utf8');
  writeFileSync(path.join(root, 'stub-output.txt'), generatedText, 'utf8');
  writeFileSync(
    path.join(root, 'bin', 'generate-dafny.mjs'),
    "import {copyFileSync, writeFileSync} from 'node:fs';\n" +
      "copyFileSync('stub-output.txt', 'shared/example.dfy.gen');\n" +
      "writeFileSync('generator-ran', '');\n",
    'utf8'
  );
  const remove = (): void => rmSync(root, {force: true, recursive: true});
  return {root, generatedPath: path.join(root, GENERATED), committedText, remove};
};

/** Runs the checker in its fixture and captures both streams. */
const runChecker = (fixture: Fixture) => {
  const result = spawnSync(process.execPath, [CHECKER], {
    cwd: fixture.root,
    encoding: 'utf8',
    env: process.env
  });
  return {status: result.status ?? 1, stderr: result.stderr, stdout: result.stdout};
};

test('a matching artefact passes', () => {
  const fixture = createFixture('same generation\n', 'same generation\n');
  try {
    const result = runChecker(fixture);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Generated Dafny artefacts are current.');
  } finally {
    fixture.remove();
  }
});

test('a hand-edited artefact fails and reports the differing lines', () => {
  const fixture = createFixture('committed line\n', 'generated line\n');
  try {
    const result = runChecker(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('differs from a fresh generation');
    expect(result.stderr).toContain('line 1');
    expect(result.stderr).toContain('committed: committed line');
    expect(result.stderr).toContain('generated: generated line');
  } finally {
    fixture.remove();
  }
});

test('the committed artefact is restored after a failed run', () => {
  const fixture = createFixture('committed line\n', 'generated line\n');
  try {
    const result = runChecker(fixture);

    expect(result.status).toBe(1);
    expect(readFileSync(fixture.generatedPath, 'utf8')).toBe(fixture.committedText);
  } finally {
    fixture.remove();
  }
});

test('an empty proof list exits successfully without generating', () => {
  const fixture = createFixture('committed line\n', 'generated line\n');
  try {
    writeFileSync(path.join(fixture.root, 'LemmaScript-files.txt'), '# nothing yet\n', 'utf8');

    const result = runChecker(fixture);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('skipping proof freshness');
    expect(existsSync(path.join(fixture.root, 'generator-ran'))).toBe(false);
  } finally {
    fixture.remove();
  }
});

test('the proof workflow covers every registered LemmaScript source', () => {
  const sources = readFileSync(path.join(REPOSITORY_ROOT, 'LemmaScript-files.txt'), 'utf8')
    .split('\n')
    .map((line) => line.trim().split(/\s+/)[0])
    .filter((source) => source && !source.startsWith('#'));
  const workflow = readFileSync(path.join(REPOSITORY_ROOT, '.github/workflows/proofs.yml'), 'utf8');
  const pullRequest = z.object({paths: z.array(z.string())});
  const trigger = z.object({on: z.object({pull_request: pullRequest})});
  const {paths} = trigger.parse(Bun.YAML.parse(workflow)).on.pull_request;
  const patterns = paths.map((pattern) => new Bun.Glob(pattern));
  expect(sources.filter((source) => !patterns.some((pattern) => pattern.match(source)))).toEqual([]);
});
