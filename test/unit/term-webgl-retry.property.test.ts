/**
 * @file Model two mounted Terms sharing one WebGL slot. Keep pool, visibility
 * sync, loss, retry and teardown real. Replace browser resources and time so
 * fast-check can shrink a failing sequence without starting Electron.
 */
import {expect, jest, spyOn, test} from 'bun:test';
import fc from 'fast-check';
import {asRendererUid} from '@shared/types/common';
import type {WebglAddon} from '@xterm/addon-webgl';
import {clock} from '../../lib/utils/clock';
import {getWebGLContextPool} from '../../lib/utils/webgl-renderer-pool';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {type TermTestHarness, withTermTestHarness} from '../testUtils/term-harness';

const panes = ['a', 'b'] as const;
type Key = (typeof panes)[number];
type Eligibility = 'visible' | 'hidden' | 'unavailable' | 'closed';
type Expected = {eligibility: Eligibility; readyAt: number; dueAt: number | null};
type Model = {now: number; owner: Key | null; retries: Key[]; panes: Record<Key, Expected>};
const cooldown = 500;
const peer = (uid: Key) => (uid === 'a' ? 'b' : 'a');
const available = (pane: Expected, now: number) =>
  pane.eligibility === 'visible' && pane.readyAt <= now && pane.dueAt === null;

function initialModel(): Model {
  return {
    now: 0,
    retries: [],
    owner: 'a',
    panes: {a: {eligibility: 'visible', readyAt: 0, dueAt: null}, b: {eligibility: 'hidden', readyAt: 0, dueAt: null}}
  };
}

function mounted(harness: TermTestHarness, uid: Key) {
  const pane = harness.createTermInstance(uid);
  const contexts = new Set<WebglAddon>();
  const listeners = new Map<WebglAddon, () => void>();
  const resource = {
    visible: uid === 'a',
    enabled: true,
    fail: false,
    scheduled: false,
    closed: false,
    subscribed: true
  };
  const attempts: number[] = [];
  // Only WebGL add-ons are loaded here. Turning ligatures off keeps the
  // renderer double independent of unrelated font registration.
  Object.assign(pane.props, {webGLRenderer: true, webGLRendererMaxContexts: 1, disableLigatures: true});
  function loadAddon(addon: WebglAddon) {
    attempts.push(clock.now());
    contexts.add(addon);
    Object.assign(addon, {
      onContextLoss(listener: () => void) {
        listeners.set(addon, listener);
      },
      dispose() {
        contexts.delete(addon);
        listeners.delete(addon);
      }
    });
    if (resource.fail) throw new Error('Synthetic WebGL attach failure');
  }
  Object.assign(pane, {termRef: document.createElement('div'), term: {loadAddon}});
  pane.disposableListeners.push({
    dispose: () => {
      resource.subscribed = false;
    }
  });
  pane.isPaneVisible = () => resource.visible;
  pane.canUseWebGLRenderer = (cooling) => resource.enabled && !cooling;
  pane.scheduleRendererVisibilitySync = () => {
    resource.scheduled = true;
  };
  pane.syncRendererForVisibility();
  return {
    pane,
    resource,
    contexts,
    listeners,
    attempts,
    reported: () => harness.Term.rendererTypes[asRendererUid(uid)],
    close() {
      if (resource.closed) return;
      resource.closed = true;
      pane.componentWillUnmount();
    }
  };
}
type Real = Record<Key, ReturnType<typeof mounted>>;

function flushVisibility(real: Real) {
  for (const uid of panes) {
    const {pane, resource} = real[uid];
    if (!resource.scheduled) continue;
    expect(resource.closed).toBe(false);
    resource.scheduled = false;
    pane.syncRendererForVisibility();
  }
}

function checkPane(model: Model, real: Real, uid: Key) {
  const {pane, contexts, listeners, reported, resource, attempts} = real[uid];
  const expected = model.panes[uid];
  const live = model.owner === uid;
  const closed = expected.eligibility === 'closed';
  expect(contexts.size).toBe(Number(live));
  expect(listeners.size).toBe(Number(live));
  expect(getWebGLContextPool(1).has(uid)).toBe(live);
  expect(resource.subscribed).toBe(!closed);
  if (!closed) expect(reported()).toBe(live ? 'WebGL' : 'DOM');
  if (live) {
    expect(available(expected, model.now)).toBe(true);
    expect(pane.webglAddon).not.toBeNull();
  } else expect(pane.webglAddon).toBeNull();
  // An unavailable but still visible pane can finish its cooldown. The
  // one-shot callback must recheck eligibility before creating any resource.
  expect(pane.webglRetryTimer !== null).toBe(expected.dueAt !== null);
  if (closed) expect(pane.disposableListeners).toHaveLength(0);
  for (const timestamp of attempts.splice(0)) expect(timestamp - start).toBeGreaterThanOrEqual(expected.readyAt);
}

function checkState(model: Model, real: Real) {
  flushVisibility(real);
  for (const uid of panes) checkPane(model, real, uid);
  const total = real.a.contexts.size + real.b.contexts.size;
  expect(total).toBeLessThanOrEqual(1);
  expect(getWebGLContextPool(1).size).toBe(total);
  const timers = panes.filter((key) => real[key].pane.webglRetryTimer !== null);
  expect(jest.getTimerCount()).toBe(timers.length);
}

// The fake clock fires equal-deadline callbacks in registration order.
// Alphabetical pane order would choose the wrong owner for consecutive losses.
function cool(model: Model, uid: Key) {
  model.panes[uid].readyAt = model.now + cooldown;
  model.panes[uid].dueAt = model.now + cooldown;
  model.retries = [...model.retries.filter((key) => key !== uid), uid];
}

function release(model: Model, uid: Key) {
  if (model.owner !== uid) return;
  const waiting = peer(uid);
  model.owner = available(model.panes[waiting], model.now) ? waiting : null;
}

type Command = fc.Command<Model, Real>;
function action(label: string, check: Command['check'], apply: Command['run']): Command {
  return {
    check,
    run(model, real) {
      apply(model, real);
      checkState(model, real);
    },
    toString: () => label
  };
}

function remove(uid: Key, target: 'hidden' | 'unavailable' | 'closed') {
  return action(
    `${target} ${uid}`,
    (m) => m.panes[uid].eligibility !== 'closed',
    (model, real) => {
      const paneState = model.panes[uid];
      if (target === 'unavailable' && paneState.readyAt > model.now) paneState.dueAt ??= model.now + cooldown;
      else paneState.dueAt = null;
      paneState.eligibility = target;
      release(model, uid);
      const {resource, pane, close} = real[uid];
      if (target === 'closed') return close();
      resource.visible = target !== 'hidden';
      resource.enabled = target !== 'unavailable';
      pane.syncRendererForVisibility();
    }
  );
}

function reveal(uid: Key, evict: boolean) {
  return action(
    `${evict ? 'evict' : 'show'} ${uid}`,
    (model) => {
      const pane = model.panes[uid];
      return (
        (pane.eligibility === 'hidden' || pane.eligibility === 'unavailable') &&
        pane.readyAt <= model.now &&
        (evict ? model.owner === peer(uid) : model.owner === null)
      );
    },
    (model, real) => {
      if (model.owner) cool(model, model.owner);
      model.owner = uid;
      model.panes[uid].eligibility = 'visible';
      model.panes[uid].dueAt = null;
      const {resource, pane} = real[uid];
      resource.visible = true;
      resource.enabled = true;
      pane.syncRendererForVisibility();
    }
  );
}

function fail(uid: Key, kind: 'loss' | 'init') {
  return action(
    `${kind} ${uid}`,
    (model) => model.owner === uid,
    (model, real) => {
      const {pane, listeners, resource, attempts} = real[uid];
      const [loss] = listeners.values();
      if (kind === 'loss') loss();
      else {
        pane.detachWebGLRenderer();
        resource.fail = true;
        pane.syncRendererForVisibility();
        resource.fail = false;
        // The failed attempt is the start of cooldown, not its retry.
        expect(attempts.shift()).toBe(start + model.now);
      }
      cool(model, uid);
      release(model, uid);
    }
  );
}

function earlyShow(uid: Key) {
  return action(
    `reveal during cooldown ${uid}`,
    (model) => model.panes[uid].eligibility === 'hidden' && model.now < model.panes[uid].readyAt,
    (model, real) => {
      const expected = model.panes[uid];
      expected.eligibility = 'visible';
      expected.dueAt = model.now + cooldown;
      model.retries = [...model.retries.filter((key) => key !== uid), uid];
      real[uid].resource.enabled = true;
      real[uid].resource.visible = true;
      real[uid].pane.syncRendererForVisibility();
    }
  );
}

function retry(ms: number) {
  return action(
    `advance ${ms}ms`,
    () => true,
    (model) => {
      model.now += ms;
      for (const key of panes) {
        const pane = model.panes[key];
        if (pane.dueAt !== null && pane.dueAt <= model.now) pane.dueAt = null;
      }
      if (!model.owner) {
        model.owner = model.retries.find((key) => available(model.panes[key], model.now)) ?? null;
      }
      jest.advanceTimersByTime(ms);
    }
  );
}

const start = 10_000;
const commands = fc.commands(
  [
    fc.constantFrom(
      ...panes.flatMap((uid) => [
        remove(uid, 'hidden'),
        earlyShow(uid),
        remove(uid, 'unavailable'),
        reveal(uid, false),
        reveal(uid, true)
      ])
    ),
    fc.constantFrom(...panes.flatMap((uid) => [fail(uid, 'loss'), fail(uid, 'init')])),
    fc.constantFrom(...[1, 499, 500, 1000, 15_000].map((ms) => retry(ms))),
    fc.constantFrom(remove('a', 'closed'), remove('b', 'closed'))
  ],
  {maxCommands: 50, size: 'large'}
);

function exercise(harness: TermTestHarness, sequence: Iterable<Command>) {
  harness.Term.rendererTypes = {};
  jest.useFakeTimers({now: start});
  const real = {a: mounted(harness, 'a'), b: mounted(harness, 'b')};
  const model = initialModel();
  try {
    checkState(model, real);
    fc.modelRun(() => ({model, real}), sequence);
    fc.modelRun(() => ({model, real}), [remove('a', 'closed'), remove('b', 'closed'), retry(20_000)]);
  } finally {
    real.a.close();
    real.b.close();
    jest.useRealTimers();
  }
}

test.serial('renderer selection and lifetime follow the one-slot model across arbitrary transitions', () =>
  withTermTestHarness((harness) => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      fc.assert(
        fc.property(commands, (sequence) => exercise(harness, sequence)),
        {numRuns: fastCheckRunCount(), seed: 320_423}
      );
    } finally {
      warn.mockRestore();
    }
  })
);

test.serial('revealing an evicted pane during cooldown keeps its delayed retry passive', () =>
  withTermTestHarness((harness) => {
    exercise(harness, [
      reveal('b', true),
      remove('a', 'hidden'),
      earlyShow('a'),
      retry(499),
      retry(1),
      remove('b', 'closed')
    ]);
  })
);
