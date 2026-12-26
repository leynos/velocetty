/** @file Pins the inherited launch precedence, Windows normalization and preserved-session fallbacks. */
import {expect, test} from 'bun:test';
import path from 'node:path';
import {
  launchWorkingDirectory,
  preservedWorkingDirectory,
  type PreservedDirectory,
  type PreservedDirectoryPorts
} from '../../../app/utils/session-working-directory';

const launchCases = [
  {platform: 'linux', argument: '/launch/../work', configuredDirectory: '/configured', expected: '/launch/../work'},
  {platform: 'linux', argument: 'relative', configuredDirectory: '/configured', expected: '/configured'},
  {platform: 'linux', argument: '', configuredDirectory: '/configured', expected: '/configured'},
  {platform: 'linux', argument: undefined, configuredDirectory: 'relative', expected: '/home'},
  {platform: 'linux', argument: undefined, configuredDirectory: undefined, expected: '/home'},
  {platform: 'darwin', argument: '/launch', configuredDirectory: '/configured', expected: '/launch'},
  {
    platform: 'win32',
    argument: 'C:\\work\\..\\workspace',
    configuredDirectory: 'D:\\configured',
    expected: 'C:\\workspace\\'
  },
  {
    platform: 'win32',
    argument: 'C:"workspace\\nested\\..\\work',
    configuredDirectory: 'D:\\configured',
    expected: 'C:\\workspace\\work\\'
  },
  {
    platform: 'win32',
    argument: '\\\\server\\share\\folder',
    configuredDirectory: 'D:\\configured',
    expected: '\\\\server\\share\\folder\\'
  },
  {platform: 'win32', argument: 'C:relative', configuredDirectory: 'D:\\configured', expected: 'D:\\configured'},
  {platform: 'win32', argument: 'relative', configuredDirectory: 'also-relative', expected: 'C:\\home'}
];

for (const example of launchCases) {
  test(`launch ${example.platform} argument ${String(example.argument)} selects ${example.expected}`, () => {
    const paths = example.platform === 'win32' ? path.win32 : path.posix;
    const input = Object.freeze({
      argument: example.argument,
      platform: example.platform,
      configuredDirectory: example.configuredDirectory,
      homeDirectory: example.platform === 'win32' ? String.raw`C:\home` : '/home'
    });
    expect(launchWorkingDirectory(input, paths)).toBe(example.expected);
  });
}

function directoryPorts(directory: string | null, exists = true, readError?: Error) {
  const reads: number[] = [];
  const existenceChecks: string[] = [];
  const errors: unknown[] = [];
  const ports: PreservedDirectoryPorts = {
    isAbsolute: path.posix.isAbsolute,
    read(pid) {
      reads.push(pid);
      if (readError) throw readError;
      return directory;
    },
    exists(cwd) {
      existenceChecks.push(cwd);
      return exists;
    },
    reportReadError: (error) => {
      errors.push(error);
    }
  };
  return {ports, reads, existenceChecks, errors};
}
const active = {profile: 'default', pty: {pid: 42}};
const ineligible: PreservedDirectory[] = [
  {preserveCWD: false, active, profile: 'default'},
  {profile: 'default'},
  {active, profile: 'other'},
  {active: {profile: 'default'}, profile: 'default'},
  {active: {profile: 'default', pty: null}, profile: 'default'}
];

for (const input of ineligible) {
  test(`ineligible active directory ${JSON.stringify(input)} performs no native lookup`, () => {
    const f = directoryPorts('/active');
    expect(preservedWorkingDirectory(input, f.ports)).toBe('');
    expect(f.reads).toEqual([]);
    expect(f.existenceChecks).toEqual([]);
  });
}

for (const preserveCWD of [undefined, true]) {
  test(`matching active directory is retained when preserveCWD is ${String(preserveCWD)}`, () => {
    const f = directoryPorts('/active');
    expect(preservedWorkingDirectory({preserveCWD, active, profile: 'default'}, f.ports)).toBe('/active');
    expect(f.reads).toEqual([42]);
    expect(f.existenceChecks).toEqual(['/active']);
    expect(f.errors).toEqual([]);
  });
}

for (const directory of [null, '', 'relative']) {
  test(`invalid native result ${String(directory)} selects the launch fallback without filesystem lookup`, () => {
    const f = directoryPorts(directory);
    const preserved = preservedWorkingDirectory({active, profile: 'default'}, f.ports);
    expect(preserved).toBe('');
    expect(f.existenceChecks).toEqual([]);
    expect(
      preserved ||
        launchWorkingDirectory(
          {platform: 'linux', configuredDirectory: '/configured', homeDirectory: '/home'},
          path.posix
        )
    ).toBe('/configured');
  });
}

test('a removed active directory falls back and a zero PID still receives a native lookup', () => {
  const f = directoryPorts('/removed', false);
  expect(preservedWorkingDirectory({active: {profile: 'default', pty: {pid: 0}}, profile: 'default'}, f.ports)).toBe(
    ''
  );
  expect(f.reads).toEqual([0]);
  expect(f.existenceChecks).toEqual(['/removed']);
});

test('native lookup failures are reported once and permit the home-directory fallback', () => {
  const error = new Error('native lookup failed');
  const f = directoryPorts(null, true, error);
  const preserved = preservedWorkingDirectory({active, profile: 'default'}, f.ports);
  expect(preserved).toBe('');
  expect(f.errors).toEqual([error]);
  expect(f.existenceChecks).toEqual([]);
  expect(preserved || launchWorkingDirectory({platform: 'linux', homeDirectory: '/home'}, path.posix)).toBe('/home');
});

test('filesystem validation failures propagate to the existing session-creation error boundary', () => {
  const f = directoryPorts('/active');
  const error = new Error('filesystem failed');
  expect(() =>
    preservedWorkingDirectory(
      {active, profile: 'default'},
      {
        ...f.ports,
        exists() {
          throw error;
        }
      }
    )
  ).toThrow(error);
  expect(f.errors).toEqual([]);
});

test('preserved Windows directories use Windows absolute-path semantics', () => {
  const directory = String.raw`C:\active`;
  const f = directoryPorts(directory);
  expect(preservedWorkingDirectory({active, profile: 'default'}, {...f.ports, isAbsolute: path.win32.isAbsolute})).toBe(
    directory
  );
  expect(f.existenceChecks).toEqual([directory]);
  const relative = directoryPorts('C:relative');
  expect(
    preservedWorkingDirectory({active, profile: 'default'}, {...relative.ports, isAbsolute: path.win32.isAbsolute})
  ).toBe('');
  expect(relative.existenceChecks).toEqual([]);
});
