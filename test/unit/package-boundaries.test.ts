/** @file Verifies the package-boundary checker rejects runtime `@shared/*` in `app/`. */
import {spawnSync} from 'node:child_process';
import {mkdtemp, mkdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

import {expect, test} from 'bun:test';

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

/** Runs the checker against `rootDir` and captures its exit status and output. */
const runChecker = (rootDir: string): CheckResult => {
  const result = spawnSync(process.execPath, [CHECKER], {cwd: rootDir, encoding: 'utf8'});
  return {status: result.status ?? 1, stderr: result.stderr, stdout: result.stdout};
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
        expect(runChecker(rootDir).status).toBe(status);
      } finally {
        await rm(rootDir, {recursive: true, force: true});
      }
    }
  },
  CHECKER_TIMEOUT_MS
);

test(
  'renderer imports exclude Electron, Node built-ins and native add-ons',
  async () => {
    const root = await createFixtureRoot();
    const forbidden = [
      'electron',
      '@electron/remote',
      'node:fs',
      'node:future-module',
      'path',
      'node-pty',
      './addon.node'
    ];
    try {
      const nativeDependencies = ['node-pty', 'native-reg', 'native-process-working-directory'];
      const dependencies = Object.fromEntries(nativeDependencies.map((name) => [name, '1.0.0']));
      await writeFixture(root, 'app/package.json', JSON.stringify({dependencies}));
      for (const name of nativeDependencies) {
        const nativeMarker = name === 'node-pty' ? 'binding.gyp' : 'build/addon.node';
        await writeFixture(root, `app/node_modules/${name}/${nativeMarker}`, 'fixture');
      }
      const imports = forbidden.map((name) => `import '${name}';`).join('\n');
      await writeFixture(root, 'lib/window.ts', imports);
      const result = runChecker(root);
      expect(result.status).toBe(1);
      for (const name of forbidden) expect(result.stderr).toContain(`${name} (privileged renderer import)`);
    } finally {
      await rm(root, {recursive: true, force: true});
    }
  },
  CHECKER_TIMEOUT_MS
);

test(
  'privileged imports are checked in JavaScript renderer source extensions',
  async () => {
    const root = await createFixtureRoot();
    const extensions = ['.js', '.jsx', '.mjs', '.cjs'] as const;
    try {
      for (const extension of extensions) {
        const statement = extension === '.cjs' ? "require('electron');" : "import 'electron';";
        await writeFixture(root, `lib/renderer${extension}`, `${statement}\n`);
      }

      await writeFixture(root, 'lib/extra.cjs', "require('electron', {});");
      const result = runChecker(root);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('lib/extra.cjs: electron (privileged renderer import)');
      for (const extension of extensions) {
        expect(result.stderr).toContain(`lib/renderer${extension}: electron (privileged renderer import)`);
      }
    } finally {
      await rm(root, {recursive: true, force: true});
    }
  },
  CHECKER_TIMEOUT_MS
);

test(
  'renderer imports exclude installed scoped packages that ship native binaries',
  async () => {
    const root = await createFixtureRoot();
    try {
      await writeFixture(root, 'app/package.json', JSON.stringify({dependencies: {'@fixture/native-addon': '1.0.0'}}));
      await writeFixture(root, 'app/node_modules/@fixture/native-addon/prebuilds/linux/addon.node', 'fixture');
      await writeFixture(
        root,
        'lib/equals.ts',
        [
          "import shell = require('electron');",
          "import filesystem = require('node:fs');",
          "import addon = require('@fixture/native-addon');"
        ].join('\n')
      );
      await writeFixture(root, 'lib/renderer.mjs', "import '@fixture/native-addon/runtime';\n");

      const result = runChecker(root);
      expect(result.status).toBe(1);
      for (const name of ['electron', 'node:fs', '@fixture/native-addon']) {
        expect(result.stderr).toContain(`lib/equals.ts: ${name} (privileged renderer import)`);
      }
      expect(result.stderr).toContain('lib/renderer.mjs: @fixture/native-addon/runtime (privileged renderer import)');
    } finally {
      await rm(root, {recursive: true, force: true});
    }
  },
  CHECKER_TIMEOUT_MS
);

test(
  'only the decorator loader can import the validated entry URL dynamically',
  async () => {
    const root = await createFixtureRoot();
    try {
      const loader = 'lib/utils/renderer-decorators.ts';
      await writeFixture(root, loader, 'await import(entry.url);');
      expect(runChecker(root).status).toBe(0);
      await writeFixture(root, loader, 'await import(other.url); require(entry.url);');
      await writeFixture(root, 'lib/renderer.ts', 'await import(entry.url);');
      const result = runChecker(root);
      expect(result.status).toBe(1);
      expect(result.stderr.match(/computed renderer import/g)).toHaveLength(3);
    } finally {
      await rm(root, {recursive: true, force: true});
    }
  },
  CHECKER_TIMEOUT_MS
);

test(
  'nested native dependencies also exclude their enclosing packages',
  async () => {
    const root = await createFixtureRoot();
    try {
      await writeFixture(root, 'node_modules/outer/node_modules/@inner/child/build/addon.node', 'fixture');
      await writeFixture(root, 'lib/nested.ts', "import 'outer';\nimport '@inner/child/runtime';\n");
      const result = runChecker(root);
      expect(result.status).toBe(1);
      for (const name of ['outer', '@inner/child/runtime']) {
        expect(result.stderr).toContain(`lib/nested.ts: ${name} (privileged renderer import)`);
      }
    } finally {
      await rm(root, {recursive: true, force: true});
    }
  },
  CHECKER_TIMEOUT_MS
);

for (const linked of [false, true]) {
  for (const declaration of ['dependencies', 'optionalDependencies', 'peerDependencies'] as const) {
    test(
      `hoisted native children in ${declaration} exclude ${linked ? 'linked' : 'installed'} renderer dependencies`,
      async () => {
        const root = await createFixtureRoot();
        try {
          const outer = linked ? 'packages/outer' : 'node_modules/outer';
          const manifest = {[declaration]: {'native-child': '1.0.0'}};
          await writeFixture(root, `${outer}/package.json`, JSON.stringify(manifest));
          await writeFixture(root, `${outer}/index.js`, "require('native-child');");
          await writeFixture(root, 'node_modules/native-child/build/addon.node', 'fixture');
          await writeFixture(root, 'node_modules/native-child/index.js', "require('./build/addon.node');");
          if (linked) await symlink(path.join(root, outer), path.join(root, 'node_modules/outer'), 'junction');
          await writeFixture(root, 'lib/renderer.ts', "import 'outer';\n");
          const result = runChecker(root);
          expect(result.status).toBe(1);
          expect(result.stderr).toContain('lib/renderer.ts: outer (privileged renderer import)');
        } finally {
          await rm(root, {recursive: true, force: true});
        }
      },
      CHECKER_TIMEOUT_MS
    );
  }
}
