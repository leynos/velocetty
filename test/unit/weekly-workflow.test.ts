/** @file Verify weekly package qualification and release permissions against the parsed Actions workflow. */
import {readFileSync} from 'node:fs';
import {expect, test} from 'bun:test';
import {z} from 'zod';

const workflow = readFileSync(new URL('../../.github/workflows/weekly.yml', import.meta.url), 'utf8');
const steps = z.array(
  z.object({
    if: z.string().optional(),
    name: z.string().optional(),
    'timeout-minutes': z.number().optional(),
    run: z.string().optional()
  })
);
const needs = z.array(z.string());
const writer = z.object({
  needs,
  if: z.string(),
  permissions: z.object({contents: z.literal('write')}),
  steps
});
const target = z.object({system: z.string(), cpu: z.string(), arch: z.string()});
const matrix = z.object({include: z.array(target)});
const packageJob = z.object({
  env: z.object({ARCH: z.string(), SYSTEM: z.string()}),
  'timeout-minutes': z.number().optional(),
  strategy: z.object({matrix}),
  steps
});
const filters = z.object({paths: z.array(z.string())});
const schema = z.object({
  on: z.object({pull_request: filters}),
  concurrency: z.object({
    group: z.literal(`weekly-\${{ github.event.pull_request.number || 'publication' }}`),
    'cancel-in-progress': z.literal(false)
  }),
  jobs: z.object({package: packageJob, publish: writer, retention: writer, verify: z.object({needs, steps})})
});
const parsed = schema.parse(Bun.YAML.parse(workflow));
const {package: packageStep, publish, retention, verify} = parsed.jobs;

test('the weekly lane follows changes to the Linux driver and its planning modules', () => {
  expect(parsed.on.pull_request.paths).toEqual(
    expect.arrayContaining(['bin/package-linux.ts', 'bin/package-linux/**'])
  );
});

function buildCommands() {
  const step = packageStep.steps.find(
    (item) => item.name === 'Build two consecutive target packages from this revision'
  );
  if (!step?.run || step.if !== undefined) throw new Error('Missing unconditional weekly package commands');
  return step.run
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .join('\n');
}

test('both active Linux branches build the matching architecture without renaming the stage', () => {
  expect(packageStep.env).toEqual({ARCH: `\${{ matrix.arch }}`, SYSTEM: `\${{ matrix.system }}`});
  expect(packageStep.strategy.matrix.include.filter(({system}) => system === 'linux')).toEqual([
    {system: 'linux', cpu: 'x86_64', arch: 'x64'},
    {system: 'linux', cpu: 'aarch64', arch: 'arm64'}
  ]);
  const build = buildCommands();
  expect(build).toContain('builder=(bun bin/run-electron-builder.mjs --publish never "--$ARCH")');
  expect(build).not.toMatch(/^mv\s+.*linux.*unpacked/m);
  const branches = [...build.matchAll(/^case "\$SYSTEM" in\nlinux\)\s+([\s\S]*?) ;;/gm)];
  expect(branches.map(([, body]) => body.split('\n'))).toEqual([
    [
      `"\${builder[@]}" --linux dir`,
      'stage=dist/linux-unpacked',
      'if [[ $ARCH == arm64 ]]; then stage=dist/linux-arm64-unpacked; fi',
      'chmod -R u=rwX,go=rX "$stage"',
      'bun bin/package-linux.ts "$ARCH" "$PREVIOUS_WEEK"',
      'extension=rpm'
    ],
    ['bun bin/package-linux.ts "$ARCH" "$WEEK"']
  ]);
});

const formats = (body: string) => [...body.matchAll(/--win ([^"\n]+)/g)].map((match) => match[1].trim());

test('the package matrix keeps Windows ARM64 portable while deferring its MSI', () => {
  expect(packageStep.strategy.matrix.include).toHaveLength(6);
  expect(packageStep.strategy.matrix.include.map(({system, cpu}) => ({system, cpu}))).toEqual([
    {system: 'linux', cpu: 'x86_64'},
    {system: 'linux', cpu: 'aarch64'},
    {system: 'windows', cpu: 'x86_64'},
    {system: 'windows', cpu: 'aarch64'},
    {system: 'macos', cpu: 'x86_64'},
    {system: 'macos', cpu: 'aarch64'}
  ]);
  const build = buildCommands();
  const branches = [...build.matchAll(/windows\)\s+if \[\[ \$CPU == aarch64 \]\]; then([\s\S]*?)else([\s\S]*?)fi ;;/g)];
  expect(branches.map(([, arm, x64]) => ({arm: formats(arm), x64: formats(x64)}))).toEqual([
    {arm: ['zip'], x64: ['msi']},
    {arm: ['zip'], x64: ['msi zip']}
  ]);
});

test('only a verified weekly outside a pull request can publish with explicit opt-in', () => {
  expect(verify.needs).toEqual(['plan', 'package']);
  expect(publish.needs).toEqual(['plan', 'verify']);
  expect(publish.if).toBe("github.event_name != 'pull_request' && vars.WEEKLY_PUBLISH == 'true'");
  expect(publish.steps.at(-1)?.run).toBe('python3 scripts/weekly/release_cli.py publish "$WEEK"');
});

test('the verification job runs the qualification CLI adapter', () => {
  expect(verify.steps.at(-1)?.run).toBe(
    'python3 scripts/weekly/qualification_cli.py "$WEEK" "$GITHUB_SHA" artifacts evidence'
  );
});

test('pruning requires a successful plan, explicit opt-in and either publication or a cleanup dispatch', () => {
  expect(retention.needs).toEqual(['plan', 'publish']);
  expect(retention.if).toBe(
    "!cancelled() && github.event_name != 'pull_request' && vars.WEEKLY_PRUNE == 'true' && needs.plan.result == 'success' && " +
      "(needs.publish.result == 'success' || inputs.cleanup == true)"
  );
  expect(retention.steps.at(-1)?.run).toBe('python3 scripts/weekly/release_cli.py prune "$WEEK"');
});

test('installer qualification has separate step and package job deadlines', () => {
  const trials = packageStep.steps.filter((step) => step.run?.includes('scripts/weekly/trial_cli.py "$WEEK"'));
  expect(packageStep['timeout-minutes']).toBe(35);
  expect(trials).toHaveLength(1);
  expect(trials[0]?.['timeout-minutes']).toBe(15);
});
