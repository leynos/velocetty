/** @file Create isolated Git repositories with stub tools for bin/prove.sh guard tests. */
import {execFileSync} from 'node:child_process';
import {chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

const REPOSITORY_ROOT = path.join(import.meta.dir, '..', '..');
const PROVE_SCRIPT = path.join(REPOSITORY_ROOT, 'bin', 'prove.sh');

/**
 * Git variables that would point a fixture at the outer repository.
 *
 * Git exports `GIT_DIR` to hooks, so a test that runs under the pre-push hook
 * would otherwise make the fixture's `git diff` inspect the real worktree.
 */
const GIT_ENV_KEYS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_COMMON_DIR',
  'GIT_PREFIX'
] as const;

/** Copies the environment without the variables that bind it to a repository. */
export const withoutGitEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const cleaned = {...env};
  for (const key of GIT_ENV_KEYS) {
    delete cleaned[key];
  }
  return cleaned;
};

/** A fixture repository the guards run inside. */
export type Fixture = Readonly<{
  readonly root: string;
}>;

/** An executable stub to place in the fixture. */
type StubFile = Readonly<{
  readonly body: string;
  readonly filePath: string;
}>;

/** Writes an executable stub, so a guard can run without the real tool. */
export const writeStub = ({body, filePath}: StubFile) => {
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, body, 'utf8');
  chmodSync(filePath, 0o755);
};

/**
 * Builds a repository-shaped fixture whose tooling is stubbed.
 *
 * The guards run before verification, so a stub `dafny`, `z3`, and `lsc` are
 * enough for every failure case; the happy-path test also gives the stub `lsc`
 * the one summary line the script insists on seeing.
 */
export const createFixture = (): Fixture => {
  const fixture: Fixture = {root: mkdtempSync(path.join(tmpdir(), 'velocetty-prove-'))};
  mkdirSync(path.join(fixture.root, 'bin'), {recursive: true});
  mkdirSync(path.join(fixture.root, 'test', 'proofs'), {recursive: true});
  copyFileSync(PROVE_SCRIPT, path.join(fixture.root, 'bin', 'prove.sh'));
  // The wrapper regeneration step only has to succeed and leave the tracked
  // artefacts unchanged; the fixture keeps those artefacts untouched.
  writeFileSync(path.join(fixture.root, 'bin', 'generate-dafny.mjs'), 'export {};\n', 'utf8');
  writeStub({body: '#!/usr/bin/env bash\necho "4.11.0"\n', filePath: path.join(fixture.root, 'fake-bin', 'dafny')});
  writeStub({body: '#!/usr/bin/env bash\nexit 0\n', filePath: path.join(fixture.root, 'fake-bin', 'z3')});
  writeStub({
    body:
      '#!/usr/bin/env bash\n' +
      "count=$(grep -cvE '^[[:space:]]*(#|$)' LemmaScript-files.txt)\n" +
      'for ((i = 0; i < count; i += 1)); do\n' +
      '  echo "Dafny program verifier finished with 1 verified, 0 errors"\n' +
      'done\n',
    filePath: path.join(fixture.root, 'node_modules', '.bin', 'lsc')
  });
  execFileSync('git', ['init', '-q'], {cwd: fixture.root, env: withoutGitEnv(process.env)});
  return fixture;
};
