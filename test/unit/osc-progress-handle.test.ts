/** @file Verify explicit OSC progress ownership with replaceable parser and clock ports. */
import type {IProgressState} from '@xterm/addon-progress';
import {expect, test} from 'bun:test';
import {attachProgress} from '../../lib/progress/progress-adapter';
import type {ProgressAddonPort, ProgressDependencies} from '../../lib/progress/progress-adapter';
import type {ProgressReport} from '@shared/types/progress';

test('remount transfers delivery without loading twice and disposal cancels it', () => {
  let emit: ((state: IProgressState) => void) | undefined;
  let callback: (() => void) | undefined;
  let loads = 0;
  let cancelled = 0;
  let disposed = 0;
  const addon: ProgressAddonPort = {
    activate() {},
    dispose() {
      disposed++;
    },
    onChange(listener: (state: IProgressState) => void) {
      emit = listener;
      return {
        dispose() {
          disposed++;
        }
      };
    }
  };
  const term = {
    loadAddon() {
      loads++;
    }
  };
  const deps: ProgressDependencies = {
    createAddon: () => addon,
    scheduler: {
      schedule(next) {
        callback = next;
        return 1;
      },
      cancel() {
        cancelled++;
        callback = undefined;
      }
    }
  };
  const first: (ProgressReport | null)[] = [];
  const second: (ProgressReport | null)[] = [];
  const original = attachProgress(term, (value) => first.push(value), deps);
  emit?.({state: 1, value: 35});
  const remounted = attachProgress(term, (value) => second.push(value), deps, original);
  expect(remounted).toBe(original);
  expect(loads).toBe(1);
  callback?.();
  expect(first).toEqual([]);
  expect(second).toEqual([{kind: 'normal', value: 35}]);
  emit?.({state: 1, value: 90});
  emit?.({state: 0, value: 0});
  callback?.();
  expect(second).toEqual([{kind: 'normal', value: 35}, null]);
  emit?.({state: 1, value: 70});
  remounted.dispose();
  callback?.();
  expect(second).toHaveLength(2);
  expect(cancelled).toBeGreaterThan(0);
  expect(disposed).toBe(2);
});
