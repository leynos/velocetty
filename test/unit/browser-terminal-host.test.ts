/** @file Validate the finite replay window and session routing without a browser. */
import {expect, test} from 'bun:test';
import {replayHost} from '../browser-terminal/replay';
import {connectSession} from '../browser-terminal/session';
import type {BrowserTerminalHost, HostEvent, TerminalRequest} from '../../lib/transport';

test('credit belongs to the receiving session and cannot be returned twice', () => {
  const host = replayHost();
  const received: string[] = [];
  const unsubscribe = host.subscribe((event) => {
    received.push(event.session);
    if (event.type === 'data') host.send({type: 'credit', session: event.session, bytes: event.bytes.length});
  });
  const size = {cols: 80, rows: 24};
  for (const session of ['A', 'B']) host.send({type: 'open', session, size});
  expect(() => host.send({type: 'open', session: 'C', size})).toThrow();
  expect(() => host.send({type: 'credit', session: 'A', bytes: 1})).toThrow();
  host.send({type: 'input', session: 'B', bytes: new Uint8Array([65])});
  host.send({type: 'close', session: 'A'});
  expect(received).toEqual(['A', 'B', 'B', 'A']);
  expect(() => host.send({type: 'resize', session: 'A', size})).toThrow();
  unsubscribe();
  host.send({type: 'close', session: 'B'});
  expect(received).toHaveLength(4);
});

test('replay output respects available credit and resumes after credit returns', () => {
  const host = replayHost();
  const outputs: Uint8Array[] = [];
  host.subscribe((event) => {
    if (event.type === 'data') outputs.push(event.bytes);
  });
  host.send({type: 'open', session: 'A', size: {cols: 80, rows: 24}});
  const openingOutput = outputs.at(0);
  if (!openingOutput) throw new Error('opening the replay session did not emit its rows');

  expect(() => host.send({type: 'input', session: 'A', bytes: new Uint8Array(65_536)})).toThrow(
    'Outside replay credit'
  );
  expect(outputs).toEqual([openingOutput]);

  host.send({type: 'credit', session: 'A', bytes: openingOutput.length});
  host.send({type: 'input', session: 'A', bytes: new Uint8Array([65])});
  expect(outputs.map(({length}) => length)).toEqual([openingOutput.length, 1]);
});

test('dimensions are positive safe integers at open and resize', () => {
  for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    for (const size of [
      {rows: invalid, cols: 80},
      {cols: invalid, rows: 24}
    ]) {
      const host = replayHost();
      expect(() => host.send({type: 'open', session: 'A', size})).toThrow('Invalid terminal size');
      host.send({type: 'open', session: 'A', size: {cols: 80, rows: 24}});
      expect(() => host.send({type: 'resize', session: 'A', size})).toThrow('Invalid terminal size');
    }
  }
});

test('host exit releases the session once and ignores late parser credit', () => {
  const requests: TerminalRequest[] = [];
  const receivers = new Set<(event: HostEvent) => void>();
  const port: BrowserTerminalHost = {
    send(request) {
      requests.push(request);
    },
    subscribe(receive) {
      receivers.add(receive);
      return () => receivers.delete(receive);
    }
  };
  const callbacks: Array<() => void> = [];
  let disabled = false;
  const size = {cols: 80, rows: 24};
  const connection = connectSession(port, 'A', size, {
    write: (_bytes, done) => callbacks.push(done),
    disableInput: () => {
      disabled = true;
    }
  });
  for (const receive of receivers) {
    receive({type: 'data', session: 'A', bytes: new Uint8Array([65])});
    receive({type: 'exit', session: 'A', code: 0});
  }
  expect(disabled).toBe(true);
  expect(receivers.size).toBe(0);
  expect(callbacks).toHaveLength(1);
  callbacks[0]?.();
  connection.input('ignored');
  connection.resize(size);
  connection.close();
  expect(requests).toEqual([
    {type: 'open', session: 'A', size},
    {type: 'close', session: 'A'}
  ]);
});
