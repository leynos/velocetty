/** @file Verifies explicit write outcomes and action ownership without action mutation. */
import {expect, test} from 'bun:test';
import {pluginOutputEnvelope, readPluginOutputEnvelope} from '../../lib/store/plugin-output-envelope';
import {TerminalOutput} from '../../lib/utils/terminal-output';
import {acceptedOffsetTotal} from '../testUtils/accepted-offset-total';
import {fixture} from '../testUtils/plugin-output-fixture';

const noop = () => {};

test('writes distinguish acceptance, a stale source owner and a closed terminal', () => {
  const old = new TerminalOutput();
  const group = old.beginSourceOutput(acceptedOffsetTotal(old.recordReceivedBytes('source')));
  if (!group) throw new Error('Expected reserved source group');
  const current = new TerminalOutput();
  const request = {data: 'source', acknowledge: noop, source: {kind: 'group' as const, group}};
  expect(current.write(request)).toEqual({kind: 'stale-group'});
  expect(old.write(request)).toEqual({kind: 'accepted'});
  old.close();
  expect(old.write(request)).toEqual({kind: 'closed'});
  expect(current.write(request)).toEqual({kind: 'stale-group'});
  expect(current.write({data: 'synthetic', acknowledge: noop, source: {kind: 'offset', bytes: null}})).toEqual({
    kind: 'accepted'
  });
  current.close();
});

test('explicit envelopes leave frozen actions unchanged and reject lookalike discriminants', () => {
  const output = new TerminalOutput();
  const source = output.beginSourceOutput(acceptedOffsetTotal(output.recordReceivedBytes('source')));
  if (!source) throw new Error('Expected reserved source group');
  const action = Object.freeze({type: 'SESSION_PTY_DATA', uid: 'session'});
  const before = Reflect.ownKeys(action);
  const envelope = pluginOutputEnvelope(action, source);
  expect(readPluginOutputEnvelope(envelope)?.source).toBe(source);
  expect(readPluginOutputEnvelope(envelope)?.action).toBe(action);
  expect(Reflect.ownKeys(action)).toEqual(before);
  expect(readPluginOutputEnvelope({kind: Symbol('plugin-output'), action, source})).toBeUndefined();
  expect(readPluginOutputEnvelope(action)).toBeUndefined();
  output.close();
});

test('a frozen original source action remains unchanged through the full real writer', () => {
  const f = fixture();
  const {action, offset} = f.source('é😀');
  const before = {...action};
  Object.freeze(action);
  f.store.dispatch(action);
  expect(action).toEqual(before);
  expect(Reflect.ownKeys(action)).toEqual(Reflect.ownKeys(before));
  f.writes[0].parsed();
  f.flush();
  expect(f.acknowledgements).toEqual([offset]);
  f.close();
});
