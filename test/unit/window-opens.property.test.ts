/** @file Check exactly-once open delivery across cold start and repeated renderer loads. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {createOpenDelivery, routeOpen} from '../../app/window-opens';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

type Open = (target: Target) => void;
type Target = {pendingOpens?: Open[]};
const operations = ['open', 'create', 'init', 'reload'] as const;
const action = fc.constantFrom(...operations);
function verifySequence(actions: ReadonlyArray<(typeof operations)[number]>) {
  const received: number[] = [];
  const sent: number[] = [];
  const state = {ready: false};
  let visible = 0;
  let active: Target | null = null;
  let deliver: (() => void) | undefined;
  const app: Target & {getLastFocusedWindow(): Target | null; createWindow?: (open: Open) => Target} = {
    getLastFocusedWindow: () => active
  };
  function create(initial?: Open) {
    active = {pendingOpens: []};
    deliver = createOpenDelivery<Target>(app, active, initial, () => {});
    return active;
  }
  function init() {
    if (!active) create();
    state.ready = true;
    visible = sent.length;
    deliver?.();
  }
  function prepareWindow() {
    if (active) return;
    app.createWindow = create;
    if (app.pendingOpens) create();
  }
  function reload() {
    if (!active) return;
    state.ready = false;
    active.pendingOpens ??= [];
  }
  function open(id: number) {
    sent.push(id);
    if (state.ready) visible++;
    routeOpen<Target>(app, () => received.push(id));
  }
  const steps = {open, create: prepareWindow, init, reload};
  for (const [id, step] of actions.entries()) {
    steps[step](id);
    expect(received).toEqual(sent.slice(0, visible));
  }
  init();
  expect(received).toEqual(sent);
}

test('creating a window for a file does not replay that file on reload', () => {
  verifySequence(['create', 'open', 'init', 'reload', 'open', 'init']);
});

test('opens wait for init and then arrive exactly once in order', () => {
  fc.assert(fc.property(fc.array(action, {maxLength: 80}), verifySequence), {numRuns: fastCheckRunCount()});
});
