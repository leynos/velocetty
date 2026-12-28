/**
 * @file Generate file routing decisions and interleaved session events.
 * Exercise executable quoting through the real session boundary independently
 * of the internal literal result representation.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {insertDroppedPath} from '../../app/ui/session-input';
import {asSessionId} from '../../app/utils/shared-ids';
import {openPath} from '../../lib/actions/open-path';
import {afterSessionOutput} from '../../lib/actions/session-file-transport';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {createTransportMock} from '../testUtils/transport-mock';

const options = {numRuns: fastCheckRunCount()};
const text = fc.string({unit: 'binary'});
const control = fc.oneof(
  fc.oneof(fc.integer({min: 0, max: 31}), fc.integer({min: 127, max: 159})).map((code) => String.fromCodePoint(code)),
  fc.constantFrom('\u2028', '\u2029')
);

test('file controls prevent both insertion and submission', () => {
  fc.assert(
    fc.property(text, control, text, (prefix, bad, suffix) => {
      const value = prefix + bad + suffix;
      for (const kind of ['regular-file', 'executable-file'] as const) {
        expect(openPath(value, kind)).toEqual({ok: false, reason: 'control-character'});
      }
      // Main and renderer have separate runtime module graphs. Pin both boundaries.
      expect(writes(value, 'bash', 'linux', 'insert')).toEqual([]);
      expect(writes(value, 'bash', 'linux', 'executable')).toEqual([]);
    }),
    options
  );
});

test('directories always select the exact cwd and never request a terminal write', () => {
  fc.assert(
    fc.property(text, (cwd) => {
      expect(openPath(cwd, 'directory')).toEqual({ok: true, kind: 'directory', cwd});
    }),
    options
  );
});

function writes(value: string, shell: string, platform: NodeJS.Platform, mode: 'insert' | 'executable') {
  const result: string[] = [];
  const session = {shell, pty: {process: shell, pid: 42}, write: (data: string) => result.push(data)};
  insertDroppedPath(session, value, {platform, foregroundExecutable: () => shell, report: () => {}}, mode);
  return result;
}

test('executables submit exactly one quoted argument with a newline, or nothing', () => {
  const shell = fc.constantFrom(
    'bash',
    'sh',
    'dash',
    'ksh',
    'zsh',
    'ash',
    'cmd.exe',
    'powershell',
    'pwsh',
    'unsupported'
  );
  fc.assert(
    fc.property(text, shell, (value, name) => {
      const literal = writes(value, name, 'linux', 'insert');
      const prefix = ['powershell', 'pwsh'].includes(name) ? '& ' : '';
      expect(writes(value, name, 'linux', 'executable')).toEqual(literal.map((input) => `${prefix + input}\n`));
      expect(writes(value, name, 'win32', 'executable')).toEqual([]);
    }),
    options
  );
});

const uid = asSessionId('00000000-0000-4000-8000-000000000001');
const other = asSessionId('00000000-0000-4000-8000-000000000002');

test('the first target output or exit settles the pending file exactly once', () => {
  const event = fc.record({target: fc.boolean(), output: fc.boolean()});
  fc.assert(
    fc.property(fc.array(event), (sequence) => {
      const {transportMock, state} = createTransportMock();
      const outcomes: boolean[] = [];
      // SAFETY: the mock erases payload types but this fixture emits only valid frames and exits.
      afterSessionOutput(
        transportMock as Parameters<typeof afterSessionOutput>[0],
        uid,
        () => outcomes.push(true),
        () => outcomes.push(false)
      );
      transportMock.emit('session data', uid);
      for (const {target, output} of sequence) {
        const id = target ? uid : other;
        if (output) transportMock.emit('session data', `${id}prompt`);
        else transportMock.emit('session exit', {uid: id});
      }
      const first = sequence.find((item) => item.target);
      expect(outcomes).toEqual(first ? [first.output] : []);
      if (first) expect(state.listenersByEvent).toEqual({});
    }),
    options
  );
});
