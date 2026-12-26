/** @file Document visibility adapter subscription and teardown. */
import {expect, test} from 'bun:test';
import {createDocumentVisibilitySource} from '../../lib/utils/output-visibility';

test('visibility source reads the injected host and removes its subscription', () => {
  const listeners = new Set<() => void>();
  const host = {
    hidden: false,
    addEventListener(_event: 'visibilitychange', listener: () => void) {
      listeners.add(listener);
    },
    removeEventListener(_event: 'visibilitychange', listener: () => void) {
      listeners.delete(listener);
    }
  };
  const source = createDocumentVisibilitySource(host);
  let changes = 0;
  const unsubscribe = source.subscribe(() => {
    changes++;
  });
  expect(source.isDocumentHidden()).toBe(false);
  host.hidden = true;
  for (const listener of listeners) listener();
  expect(source.isDocumentHidden()).toBe(true);
  expect(changes).toBe(1);
  unsubscribe();
  expect(listeners.size).toBe(0);
});
