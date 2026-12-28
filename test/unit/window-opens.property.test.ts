/** @file Check exactly-once open delivery across cold start and repeated renderer loads. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {createOpenQueue} from '../../app/window-opens';
import {
  quietQueueDiagnostics,
  activationWindow,
  reloadActivationWindow,
  idleSessions
} from '../testUtils/activation-window';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

type Open = (target: Target) => void;
type Target = Electron.BrowserWindow;
const operations = ['open', 'create', 'init', 'reload'] as const;
const action = fc.constantFrom(...operations);
function verifySequence(actions: ReadonlyArray<(typeof operations)[number]>) {
  const received: number[] = [];
  const sent: number[] = [];
  const state = {ready: false};
  let visible = 0;
  let active: Target | null = null;
  let deliver: (() => void) | undefined;
  let ready = false;
  const queue = createOpenQueue({
    getLastFocusedWindow: () => active,
    diagnostics: quietQueueDiagnostics,
    createWindow: (open) => {
      if (!ready) return {kind: 'not-ready'};
      create(open);
      return {kind: 'created'};
    }
  });
  function create(initial?: Open) {
    active = activationWindow();
    deliver = queue.bind(active, idleSessions, initial, () => {});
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
    ready = true;
    if (sent.length > 0) create();
  }
  function reload() {
    if (!active) return;
    state.ready = false;
    reloadActivationWindow(active);
  }
  function open(id: number) {
    sent.push(id);
    if (state.ready) visible++;
    queue.route(() => received.push(id));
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
