/** @file Model process activations and document readiness without a live desktop.
 * The suite exercises window-opens.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {createOpenQueue, type WindowCreationResult} from '../../app/window-opens';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

type Creation = WindowCreationResult['kind'];
type Activation = 'file' | 'ssh';
type Handle = Readonly<{key: symbol}>;

function harness() {
  const received: string[] = [];
  let focused: Handle | null = null;
  let creation: Creation = 'not-ready';
  let ready: (() => void) | undefined;
  const sessions = {
    launch: ({host}: {host: string}) => received.push(host),
    failed: () => received.push('failed')
  };
  const queue = createOpenQueue<Handle>({
    getLastFocusedWindow: () => focused,
    createWindow: (open) => {
      if (creation === 'failed') return {kind: creation, error: new Error('creation failed')};
      if (creation === 'created') bind(open);
      return {kind: creation};
    },
    diagnostics: {
      measureLaunch: (command) => command(),
      failed: () => received.push('error'),
      queued: () => {},
      deliveryFailed: (failure: unknown) => {
        throw new Error('Unexpected delivery failure', {cause: failure});
      },
      delivered: () => {}
    }
  });
  function bind(initial?: (window: Handle) => void) {
    focused = {key: Symbol()};
    ready = queue.bind(focused, sessions, initial, () => received.push('default'));
  }
  function send(kind: Activation, id: string) {
    return kind === 'file'
      ? queue.route(() => received.push(id))
      : queue.ssh({kind: 'destination', host: id, login: '', port: ''});
  }
  return {
    received,
    bind,
    send,
    init: () => {
      if (!ready) throw new Error('No bound window');
      ready();
    },
    close: () => {
      focused = null;
    },
    setCreation: (result: Creation) => {
      creation = result;
    }
  };
}

const activations = fc.array(fc.constantFrom<Activation>('file', 'ssh'), {maxLength: 8});
const lifecycle = fc.record({
  creation: fc.constantFrom<Creation>('created', 'failed', 'unavailable'),
  before: activations,
  after: activations,
  reload: fc.boolean()
});

test('a replacement drains cold requests before its explicit activation, once', () => {
  const desktop = harness();
  desktop.send('file', 'first');
  desktop.send('ssh', 'second');
  desktop.bind();
  desktop.close();
  desktop.setCreation('created');
  desktop.send('ssh', 'third');
  expect(desktop.received).toEqual([]);
  desktop.init();
  desktop.init();
  expect(desktop.received).toEqual(['first', 'second', 'third', 'default']);
});

test('activation order follows the process backlog and each document initialization', () => {
  fc.assert(
    fc.property(activations, fc.array(lifecycle, {minLength: 1, maxLength: 6}), (cold, windows) => {
      const desktop = harness();
      const expected: string[] = [];
      const backlog = cold.map((kind, index) => {
        const id = `cold-${index}`;
        expect(desktop.send(kind, id).kind).toBe('queued');
        return id;
      });
      for (const [index, step] of windows.entries()) {
        desktop.setCreation(step.creation);
        const id = `initial-${index}`;
        const created = step.creation === 'created';
        expect(desktop.send('ssh', id).kind).toBe(created ? 'window-created' : 'failed');
        if (!created) desktop.bind();
        const waiting = step.before.map((kind, i) => {
          const label = `${id}-before-${i}`;
          expect(desktop.send(kind, label).kind).toBe('queued');
          return label;
        });
        expect(desktop.received).toEqual(expected);
        desktop.init();
        const fallback = backlog.length === 0 ? ['default'] : [];
        const first = created ? [id] : fallback;
        expected.push(...backlog.splice(0), ...first, ...waiting);
        expect(desktop.received).toEqual(expected);
        for (const [i, kind] of step.after.entries()) {
          const label = `${id}-after-${i}`;
          expect(desktop.send(kind, label).kind).toBe('delivered');
          expected.push(label);
        }
        if (step.reload) {
          desktop.init();
          expected.push('default');
        }
        expect(desktop.received).toEqual(expected);
        desktop.close();
      }
    }),
    {numRuns: fastCheckRunCount()}
  );
});
