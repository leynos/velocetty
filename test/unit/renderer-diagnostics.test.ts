/** @file Pin diagnostic labels and snapshot isolation across the renderer boundary. */
import {expect, test} from 'bun:test';
import {createRendererWarnings} from '../../app/renderer-warning';
import {createDecoratorCounters} from '../../lib/utils/renderer-diagnostics';

test('request counts aggregate senders without retaining their identifiers', () => {
  const logged: Array<[number | undefined, number]> = [];
  const warnings = createRendererWarnings((_channel, _category, id, count) => logged.push([id, count]));
  warnings.warn('window:bootstrap', 'unregistered-document', 11);
  warnings.snapshot().clear();
  warnings.warn('window:bootstrap', 'unregistered-document', 22);
  expect(logged).toEqual([
    [11, 1],
    [22, 2]
  ]);
  expect([...warnings.snapshot()]).toEqual([['window:bootstrap:unregistered-document', 2]]);
});

test('decorator failures distinguish phases while discarding arbitrary names and messages', () => {
  const counters = createDecoratorCounters();
  counters.record('load', new TypeError('private path'));
  counters.record('load', 'invalid-module');
  counters.record('registration', Object.assign(new Error('sample'), {name: 'private name'}));
  counters.record('unload', null);
  counters.record('reload', new SyntaxError('sample'));
  counters.snapshot().clear();
  expect(counters.record('reload', new SyntaxError('sample'))).toEqual({category: 'SyntaxError', count: 2});
  expect([...counters.snapshot()]).toEqual([
    ['load:TypeError', 1],
    ['load:invalid-module', 1],
    ['registration:Error', 1],
    ['unload:UnknownError', 1],
    ['reload:SyntaxError', 2]
  ]);
});

test('decorator counter instances do not share failure state', () => {
  const first = createDecoratorCounters();
  const second = createDecoratorCounters();

  first.record('load', new TypeError('fixture'));

  expect([...first.snapshot()]).toEqual([['load:TypeError', 1]]);
  expect([...second.snapshot()]).toEqual([]);
});
