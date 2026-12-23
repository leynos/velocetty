/** @file Verifies explicit write outcomes and action ownership without action mutation. */
import {expect, test} from 'bun:test';
import {OutputRegistry} from '../../lib/utils/output-registry';
import {TerminalOutput} from '../../lib/utils/terminal-output';
import {fixture} from '../testUtils/plugin-output-fixture';

const noop = () => {};

test('writes distinguish acceptance, a stale source owner and a closed terminal', () => {
  const old = new TerminalOutput();
  const group = old.beginSourceOutput(old.recordReceivedBytes('source'));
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

test('registry scope never mutates frozen actions and masks nested synthetic forwarding', () => {
  const outputs = new OutputRegistry();
  const output = outputs.ensureSession('session');
  const group = output.beginSourceOutput(output.recordReceivedBytes('source'));
  if (!group) throw new Error('Expected reserved source group');
  const action = Object.freeze({type: 'SESSION_PTY_DATA', uid: 'session'});
  const before = Reflect.ownKeys(action);
  expect(
    outputs.routePluginWrite(action, group, () => {
      expect(outputs.sourceGroupFor(action)).toBe(group);
      outputs.routePluginWrite(action, undefined, () => expect(outputs.sourceGroupFor(action)).toBeUndefined());
      expect(outputs.sourceGroupFor(action)).toBe(group);
      return 'result';
    })
  ).toBe('result');
  expect(outputs.sourceGroupFor(action)).toBeUndefined();
  expect(Reflect.ownKeys(action)).toEqual(before);
  expect(() =>
    outputs.routePluginWrite(action, group, () => {
      throw new Error('failure');
    })
  ).toThrow('failure');
  expect(outputs.sourceGroupFor(action)).toBeUndefined();
  outputs.closeAll();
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
