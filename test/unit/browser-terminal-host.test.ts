/** @file Validate the finite replay window and session routing without a browser. */
import {expect, test} from 'bun:test';
import {replayHost} from '../browser-terminal/replay';
import {forwardInput} from '../browser-terminal/input';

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

test('empty composition sends no frame and repeated text survives exact credit accounting', () => {
  const host = replayHost();
  const output: number[][] = [];
  host.subscribe((event) => {
    if (event.type !== 'data') return;
    output.push([...event.bytes]);
    host.send({type: 'credit', session: event.session, bytes: event.bytes.length});
  });
  host.send({type: 'open', session: 'A', size: {cols: 80, rows: 24}});
  for (const text of ['', 'x', 'x', '', 'é']) forwardInput(host, 'A', text);
  expect(output.slice(1)).toEqual([[120], [120], [195, 169]]);
  expect(() => host.send({type: 'credit', session: 'A', bytes: 0})).toThrow('Invalid credit');
});
