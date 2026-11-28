/**
 * @file Fixture tests for `scripts/check-proof-freshness.mjs`.
 *
 * The checker decides whether a stale or hand-edited generated artefact fails
 * the gate, and it must leave the committed copy in place afterwards. Each
 * case runs the real script in a temporary repository whose generator is a
 * stub, so the comparison and the restore are exercised end to end.
 */
import {spawnSync} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

import {afterEach, expect, test} from 'bun:test';

const REPOSITORY_ROOT = path.join(import.meta.dir, '..', '..');
const CHECKER = path.join(REPOSITORY_ROOT, 'scripts', 'check-proof-freshness.mjs');

/** A repository-shaped directory the checker runs inside. */
type Fixture = Readonly<{
  readonly root: string;
  readonly generatedPath: string;
  readonly committedText: string;
}>;

/** The one artefact every fixture lists. */
const SOURCE = 'shared/example.ts';
const GENERATED = 'shared/example.dfy.gen';

const fixtures: string[] = [];

/**
 * Builds a fixture whose `bun` is a stub writing a chosen generation.
 *
 * The checker shells out to `bun bin/generate-dafny.mjs`; the stub stands in
 * for that wrapper and copies `stub-output.txt` over the artefact, so a case
 * controls exactly what a fresh generation produces.
 */
const createFixture = (committedText: string, generatedText: string): Fixture => {
  const root = mkdtempSync(path.join(tmpdir(), 'velocetty-freshness-'));
  fixtures.push(root);
  mkdirSync(path.join(root, 'shared'), {recursive: true});
  mkdirSync(path.join(root, 'fake-bin'), {recursive: true});
  writeFileSync(path.join(root, 'LemmaScript-files.txt'), `${SOURCE}\n`, 'utf8');
  writeFileSync(path.join(root, GENERATED), committedText, 'utf8');
  writeFileSync(path.join(root, 'stub-output.txt'), generatedText, 'utf8');
  const stub = path.join(root, 'fake-bin', 'bun');
  writeFileSync(stub, '#!/usr/bin/env bash\ncp stub-output.txt shared/example.dfy.gen\n', 'utf8');
  chmodSync(stub, 0o755);
  return {root, generatedPath: path.join(root, GENERATED), committedText};
};

/** Runs the checker in its fixture and captures both streams. */
const runChecker = (fixture: Fixture) => {
  const result = spawnSync(process.execPath, [CHECKER], {
    cwd: fixture.root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${path.join(fixture.root, 'fake-bin')}:${process.env.PATH ?? ''}`
    }
  });
  return {status: result.status ?? 1, stderr: result.stderr, stdout: result.stdout};
};

afterEach(() => {
  for (const root of fixtures.splice(0)) {
    rmSync(root, {force: true, recursive: true});
  }
});

test('a matching artefact passes', () => {
  const fixture = createFixture('same generation\n', 'same generation\n');

  const result = runChecker(fixture);

  expect(result.status).toBe(0);
  expect(result.stdout).toContain('Generated Dafny artefacts are current.');
});

test('a hand-edited artefact fails and reports the differing lines', () => {
  const fixture = createFixture('committed line\n', 'generated line\n');

  const result = runChecker(fixture);

  expect(result.status).toBe(1);
  expect(result.stderr).toContain('differs from a fresh generation');
  expect(result.stderr).toContain('line 1');
  expect(result.stderr).toContain('committed: committed line');
  expect(result.stderr).toContain('generated: generated line');
});

test('the committed artefact is restored after a failed run', () => {
  const fixture = createFixture('committed line\n', 'generated line\n');

  const result = runChecker(fixture);

  expect(result.status).toBe(1);
  expect(readFileSync(fixture.generatedPath, 'utf8')).toBe(fixture.committedText);
});

test('an empty proof list exits successfully without generating', () => {
  const fixture = createFixture('committed line\n', 'generated line\n');
  writeFileSync(path.join(fixture.root, 'LemmaScript-files.txt'), '# nothing yet\n', 'utf8');
  const stubMarker = path.join(fixture.root, 'stub-ran');
  writeFileSync(
    path.join(fixture.root, 'fake-bin', 'bun'),
    `#!/usr/bin/env bash\ntouch ${JSON.stringify(stubMarker)}\n`,
    'utf8'
  );

  const result = runChecker(fixture);

  expect(result.status).toBe(0);
  expect(result.stdout).toContain('skipping proof freshness');
  expect(existsSync(stubMarker)).toBe(false);
});
