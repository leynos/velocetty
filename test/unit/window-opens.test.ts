/** @file Verify open-event ordering across application launch, decorator import and reload. */
import {expect, test} from 'bun:test';
import {deliverOpens, routeOpen} from '../../app/window-opens';

type Window = {pendingOpens?: Array<(win: Window) => void>};

test('two cold opens and two delayed by decorator import reach the initialized window in order', () => {
  const delivered: string[] = [];
  let active: Window | null = null;
  const app = {getLastFocusedWindow: (): Window | null => active, pendingOpens: undefined};
  const open = (path: string) => routeOpen<Window>(app, () => delivered.push(path));
  const initial = () => delivered.push('default');
  open('cold-a');
  open('cold-b');
  active = {pendingOpens: []};
  open('loading-a');
  open('loading-b');
  expect(delivered).toEqual([]);
  deliverOpens<Window>(app, active, initial);
  expect(delivered).toEqual(['cold-a', 'cold-b', 'loading-a', 'loading-b']);
  open('ready');
  active.pendingOpens = [];
  open('reload');
  expect(delivered.at(-1)).toBe('ready');
  deliverOpens<Window>(app, active, initial);
  expect(delivered.slice(4)).toEqual(['ready', 'default', 'reload']);
});

test('the open that creates a window precedes events while its renderer starts', () => {
  const window: Window = {pendingOpens: []};
  const delivered: number[] = [];
  let initial: ((win: Window) => void) | undefined;
  const app = {
    getLastFocusedWindow: () => (initial ? window : null),
    createWindow: (open: (win: Window) => void) => {
      initial = open;
      return window;
    }
  };
  routeOpen<Window>(app, () => delivered.push(1));
  routeOpen<Window>(app, () => delivered.push(2));
  if (!initial) throw new Error('Window was not created');
  deliverOpens<Window>({}, window, initial);
  expect(delivered).toEqual([1, 2]);
});
