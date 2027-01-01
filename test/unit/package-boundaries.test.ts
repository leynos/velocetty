/** @file Check package rules, symbolic links, cycles and shared source identity. */
import {spawnSync} from 'node:child_process';
import {link, mkdtemp, mkdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

import {expect, test} from 'bun:test';
import {checkPackageBoundaries} from '../../scripts/check-package-boundaries.mjs';

/** The checker under test; it reads `process.cwd()` as the repository root. */
const CHECKER = path.join(import.meta.dir, '..', '..', 'scripts', 'check-package-boundaries.mjs');

/**
 * Allowance for one checker run.
 *
 * Each run starts a fresh `bun` process that loads the TypeScript compiler,
 * which takes seconds and stretches further when the suite runs concurrently
 * alongside other work, so Bun's five-second default is too tight.
 */
const CHECKER_TIMEOUT_MS = 30_000;

/** One checker run's outcome, as the test needs to see it. */
type CheckResult = {
  readonly status: number;
  readonly stderr: string;
  readonly stdout: string;
};

/** Creates an isolated temporary repository root for one fixture. */
const createFixtureRoot = () => mkdtemp(path.join(tmpdir(), 'velocetty-boundaries-'));

/** Writes a fixture source file, creating its parent directory as needed. */
const writeFixture = async (rootDir: string, relativePath: string, content: string) => {
  const filePath = path.join(rootDir, relativePath);
  await mkdir(path.dirname(filePath), {recursive: true});
  await writeFile(filePath, content, 'utf8');
};

/** Capture checker outcomes and throw on timeouts, signals or launch errors. */
const runChecker = (rootDir: string, ...args: string[]): CheckResult => {
  const result = spawnSync(process.execPath, [CHECKER, ...args], {
    cwd: rootDir,
    encoding: 'utf8',
    timeout: CHECKER_TIMEOUT_MS
  });
  if (result.error) throw result.error;
  if (result.status === null) throw new Error(`Checker terminated by ${result.signal}`);
  return {status: result.status, stderr: result.stderr, stdout: result.stdout};
};

/** Runs the checker over one `app/` fixture and returns its outcome. */
const checkAppFixture = async (fixtureName: string, content: string): Promise<CheckResult> => {
  const rootDir = await createFixtureRoot();
  try {
    await writeFixture(rootDir, `app/${fixtureName}`, content);
    return runChecker(rootDir);
  } finally {
    await rm(rootDir, {recursive: true, force: true});
  }
};

/** One import shape and the outcome the checker must produce for it. */
type CheckerCase = {
  readonly content: string;
  readonly expectedOutput: string;
  readonly fixtureName: string;
  readonly isRejected: boolean;
  readonly title: string;
};

const CHECKER_CASES: readonly CheckerCase[] = [
  {
    content:
      "import type {A} from '@shared/types/config';\nimport {type B} from '@shared/types/other';\nexport type Both = A | B;\n",
    expectedOutput: 'Package boundary check passed.',
    fixtureName: 'type-only.ts',
    isRejected: false,
    title: 'a type-only import of @shared from app/ passes'
  },
  {
    content: "import {a} from '@shared/x';\nconsole.log(a);\n",
    expectedOutput: 'runtime `@shared/*` import in app/',
    fixtureName: 'runtime.ts',
    isRejected: true,
    title: 'a runtime import of @shared from app/ fails with the packaging reason'
  },
  {
    // The value binding survives compilation, so the clause is not type-only
    // even though it also carries a type import.
    content: "import {type A, b} from '@shared/x';\nconsole.log(b);\n",
    expectedOutput: 'runtime `@shared/*` import in app/',
    fixtureName: 'mixed.ts',
    isRejected: true,
    title: 'a mixed type and value import of @shared from app/ fails'
  },
  {
    // `import('x', {with: {type: 'json'}})` names its module in the first
    // argument; skipping the two-argument form would let it through.
    content: "const load = () => import('@shared/x', {with: {type: 'json'}});\nexport {load};\n",
    expectedOutput: 'runtime `@shared/*` import in app/',
    fixtureName: 'dynamic.ts',
    isRejected: true,
    title: 'a two-argument dynamic import of @shared from app/ is analysed'
  }
];

for (const {content, expectedOutput, fixtureName, isRejected, title} of CHECKER_CASES) {
  test(
    title,
    async () => {
      const result = await checkAppFixture(fixtureName, content);

      expect(result.status).toBe(isRejected ? 1 : 0);
      // A pass reports itself on stdout; a rejection explains itself on stderr.
      expect(isRejected ? result.stderr : result.stdout).toContain(expectedOutput);
    },
    CHECKER_TIMEOUT_MS
  );
}

test(
  'renderer code cannot import backend runtime diagnostics',
  async () => {
    for (const [file, specifier, status] of [
      ['lib/index.tsx', '../app/runtime/output-diagnostics', 1],
      ['lib/components/other.tsx', '../../app/runtime/output-diagnostics', 1]
    ] as const) {
      const rootDir = await createFixtureRoot();
      try {
        await writeFixture(
          rootDir,
          file,
          `import {OutputDiagnostics} from '${specifier}';\nconsole.log(OutputDiagnostics);\n`
        );
        const result = runChecker(rootDir);
        expect(result.status).toBe(status);
        expect(result.stderr).toContain(`[frontend] ${path.normalize(file)}: ${specifier}`);
      } finally {
        await rm(rootDir, {recursive: true, force: true});
      }
    }
  },
  CHECKER_TIMEOUT_MS
);

test(
  'directory aliases and cycles leave one diagnostic for the physical source',
  async () => {
    const root = await createFixtureRoot();
    const source = path.join(root, 'app', 'source');
    try {
      await writeFixture(root, 'app/source/view.ts', "import '@frontend/view';\n");
      await writeFixture(root, 'outside/src/view.ts', "import '@backend/view';\n");
      await symlink(source, path.join(root, 'app', 'alias'), 'junction');
      await symlink(source, path.join(source, 'cycle'), 'junction');
      await symlink(path.join(root, 'outside'), path.join(root, 'frontend'), 'junction');

      const result = runChecker(root);
      expect(result.status).toBe(1);
      expect(result.stderr.trim().split('\n')).toEqual([
        'Package boundary violations found:',
        `- [backend] ${path.join('app', 'source', 'view.ts')}: @frontend/view`
      ]);
    } finally {
      await rm(root, {recursive: true, force: true});
    }
  },
  CHECKER_TIMEOUT_MS
);

test(
  'hard links share one parse and apply each importing path’s layer rules',
  async () => {
    const root = await createFixtureRoot();
    try {
      const frontend = path.join(root, 'lib', 'view.ts');
      const backend = path.join(root, 'app', 'view.ts');
      await writeFixture(root, 'lib/view.ts', "import '@frontend/view';\n");
      await mkdir(path.dirname(backend), {recursive: true});
      await link(frontend, backend);
      const result = runChecker(root, '--trace-parses');
      expect(result.stdout.trim()).toBe('Parsing boundary source');
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`[backend] ${path.join('app', 'view.ts')}: @frontend/view`);
      expect(result.stderr).not.toContain('[frontend]');
    } finally {
      await rm(root, {recursive: true, force: true});
    }
  },
  CHECKER_TIMEOUT_MS
);

test(
  'a conflicting hard-link extension reports a clear checker diagnostic',
  async () => {
    const root = await createFixtureRoot();
    const source = path.join(root, 'lib', 'view.ts');
    const conflicting = path.join(root, 'app', 'view.tsx');
    try {
      await writeFixture(root, 'lib/view.ts', 'export {};\n');
      await mkdir(path.dirname(conflicting), {recursive: true});
      await link(source, conflicting);

      const result = runChecker(root);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Conflicting hard-link source extensions');
      expect(result.stderr).toContain(conflicting);
    } finally {
      await rm(root, {recursive: true, force: true});
    }
  },
  CHECKER_TIMEOUT_MS
);

test(
  'each checker run owns a new parse cache and receives an explicit observer',
  async () => {
    const root = await createFixtureRoot();
    const parsed: string[] = [];
    try {
      await writeFixture(root, 'lib/view.ts', 'export {};\n');
      await writeFixture(root, 'app/view.ts', "import '@frontend/view';\n");
      const run = () =>
        checkPackageBoundaries({
          rootDir: root,
          identityOf: () => 'one-source',
          onParse: (filePath: string) => parsed.push(filePath)
        });

      expect(run()).toEqual([]);
      await writeFixture(root, 'lib/view.ts', "import '@backend/view';\n");
      const secondRun = run();

      expect(secondRun).toHaveLength(1);
      expect(secondRun[0]?.layer).toBe('frontend');
      expect(parsed).toEqual([path.join(root, 'lib', 'view.ts'), path.join(root, 'lib', 'view.ts')]);
    } finally {
      await rm(root, {recursive: true, force: true});
    }
  },
  CHECKER_TIMEOUT_MS
);

test.skipIf(process.platform === 'win32')(
  'a file symlink contributes no additional import path',
  async () => {
    const root = await createFixtureRoot();
    try {
      await writeFixture(root, 'app/view.ts', "import '@frontend/view';\n");
      await symlink('view.ts', path.join(root, 'app', 'link.ts'));
      const result = runChecker(root);
      expect(result.status).toBe(1);
      expect(result.stderr.trim().split('\n')).toEqual([
        'Package boundary violations found:',
        '- [backend] app/view.ts: @frontend/view'
      ]);
    } finally {
      await rm(root, {recursive: true, force: true});
    }
  },
  CHECKER_TIMEOUT_MS
);
