/** @file Model queued SSH failures and coalesced local-session recovery transitions.
 * The suite exercises launch-failure, launch-diagnostics, ssh-address, window-activation and window-opens.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {createLaunchFailureReporter} from '../../app/launch-failure';
import type {RecoveryOutcome} from '../../app/utils/launch-diagnostics';
import type {SshDestination} from '../../app/utils/ssh-address';
import {windowLaunchNotifications} from '../../app/ui/window-activation';
import {createOpenQueue} from '../../app/window-opens';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

type LaunchOutcome = 'success' | 'failure';
type LocalOutcome = 'success' | 'failure';
type Model = {
  windowReady: boolean;
  queued: LaunchOutcome[];
  liveSession: boolean;
  recoveryPending: boolean;
  sshFailures: number;
  localAttempts: number;
  localFailures: number;
  recoveryOutcomes: RecoveryOutcome[];
};
type Real = {
  ready: () => void;
  queue: ReturnType<typeof createOpenQueue>;
  microtasks: Array<() => void>;
  notifications: unknown[][];
  recoveryOutcomes: RecoveryOutcome[];
  liveSessions: number;
  localOutcome: LocalOutcome;
  localAttempts: number;
};
type Setup = Readonly<{model: Model; real: Real}>;

const openSshNotice = ['add notification', {text: 'Unable to start OpenSSH.', url: '', dismissable: true}];
const localNotice = ['add notification', {text: 'Unable to start a local terminal.', url: '', dismissable: true}];
const MAX_COMMANDS = 40;
const options = {numRuns: fastCheckRunCount()};

function sshRequest(outcome: LaunchOutcome): SshDestination {
  return {kind: 'destination', host: outcome, login: '', port: ''};
}

function setup(): Setup {
  const notifications: unknown[][] = [];
  const microtasks: Array<() => void> = [];
  const recoveryOutcomes: RecoveryOutcome[] = [];
  const window = {};
  let liveSessions = 0;
  let localOutcome: LocalOutcome = 'success';
  let localAttempts = 0;
  const reportFailure = createLaunchFailureReporter({
    notify: windowLaunchNotifications({
      emit: (...event: unknown[]) => {
        notifications.push(event);
        return true;
      }
    }),
    readLiveSessionCount: () => liveSessions,
    startLocalSession: () => {
      localAttempts += 1;
      if (localOutcome === 'failure') throw new Error('private PTY startup detail');
      liveSessions += 1;
    },
    reportRecovery: (outcome) => recoveryOutcomes.push(outcome),
    scheduleMicrotask: (task) => microtasks.push(task)
  });
  const queue = createOpenQueue({
    getLastFocusedWindow: () => window,
    createWindow: () => ({kind: 'unavailable'}),
    diagnostics: {
      measureLaunch: (command) => command(),
      failed: () => {},
      queued: () => {},
      deliveryFailed: (failure: unknown) => {
        throw new Error('Unexpected delivery failure', {cause: failure});
      },
      delivered: () => {}
    }
  });
  const ready = queue.bind(
    window,
    {
      launch: (request) => {
        if (request.host === 'failure') throw new Error('private SSH launch detail');
        liveSessions += 1;
      },
      failed: reportFailure
    },
    undefined,
    () => {}
  );
  return {
    model: {
      windowReady: false,
      queued: [],
      liveSession: false,
      recoveryPending: false,
      sshFailures: 0,
      localAttempts: 0,
      localFailures: 0,
      recoveryOutcomes: []
    },
    real: {
      ready,
      queue,
      microtasks,
      notifications,
      recoveryOutcomes,
      get liveSessions() {
        return liveSessions;
      },
      set liveSessions(value: number) {
        liveSessions = value;
      },
      get localOutcome() {
        return localOutcome;
      },
      set localOutcome(value: LocalOutcome) {
        localOutcome = value;
      },
      get localAttempts() {
        return localAttempts;
      },
      set localAttempts(value: number) {
        localAttempts = value;
      }
    }
  };
}

function noticeCount(events: readonly unknown[][], notice: unknown[]) {
  const expected = JSON.stringify(notice);
  return events.filter((event) => JSON.stringify(event) === expected).length;
}

function assertInvariants(model: Model, real: Real) {
  expect(real.microtasks.length).toBeLessThanOrEqual(1);
  expect(real.microtasks).toHaveLength(model.recoveryPending ? 1 : 0);
  expect(real.liveSessions > 0).toBe(model.liveSession);
  expect(real.localAttempts).toBe(model.localAttempts);
  expect(real.recoveryOutcomes).toEqual(model.recoveryOutcomes);
  expect(noticeCount(real.notifications, openSshNotice)).toBe(model.sshFailures);
  expect(noticeCount(real.notifications, localNotice)).toBe(model.localFailures);
  expect(JSON.stringify(real.notifications)).not.toContain('private');
}

function modelFailure(model: Model) {
  model.sshFailures += 1;
  if (!model.recoveryPending && !model.liveSession) model.recoveryPending = true;
}

function modelLaunch(model: Model, outcome: LaunchOutcome) {
  if (outcome === 'success') model.liveSession = true;
  else modelFailure(model);
}

function command(name: string, run: (model: Model, real: Real) => void, check: (model: Model) => boolean = () => true) {
  return {check, run, toString: () => name};
}

function queueLaunch(outcome: LaunchOutcome): fc.Command<Model, Real> {
  return command(`queued SSH launch ${outcome}`, (model, real) => {
    real.queue.ssh(sshRequest(outcome));
    if (model.windowReady) modelLaunch(model, outcome);
    else model.queued.push(outcome);
    assertInvariants(model, real);
  });
}

const windowReady = command(
  'window ready',
  (model, real) => {
    const queued = [...model.queued];
    model.queued.length = 0;
    model.windowReady = true;
    real.ready();
    queued.forEach((outcome) => modelLaunch(model, outcome));
    assertInvariants(model, real);
  },
  (model) => !model.windowReady
);

function changeLiveSession(liveSession: boolean): fc.Command<Model, Real> {
  return command(`live-session change ${liveSession}`, (model, real) => {
    model.liveSession = liveSession;
    real.liveSessions = liveSession ? 1 : 0;
    assertInvariants(model, real);
  });
}

function runRecovery(outcome: LocalOutcome): fc.Command<Model, Real> {
  return command(
    `local-session start ${outcome}`,
    (model, real) => {
      real.localOutcome = outcome;
      real.microtasks.shift()?.();
      model.recoveryPending = false;
      if (!model.liveSession) {
        model.localAttempts += 1;
        model.recoveryOutcomes.push('started');
        if (outcome === 'success') {
          model.liveSession = true;
          model.recoveryOutcomes.push('succeeded');
        } else {
          model.localFailures += 1;
          model.recoveryOutcomes.push('failed');
        }
      }
      assertInvariants(model, real);
    },
    (model) => model.recoveryPending
  );
}

const commands = fc.commands(
  [
    fc.constantFrom<LaunchOutcome>('success', 'failure').map((outcome) => queueLaunch(outcome)),
    fc.constant(windowReady),
    fc.boolean().map((liveSession) => changeLiveSession(liveSession)),
    fc.constantFrom<LocalOutcome>('success', 'failure').map((outcome) => runRecovery(outcome))
  ],
  {maxCommands: MAX_COMMANDS}
);

test('SSH launch failures and open-queue transitions refine the recovery model', () => {
  fc.assert(
    fc.property(commands, (sequence) => fc.modelRun(setup, sequence)),
    options
  );
});

test('generated command samples include each launch and recovery transition', () => {
  const samples = fc.sample(commands, {numRuns: 100, seed: 397_202_612});
  const names = new Set(samples.flatMap((sequence) => [...sequence].map((entry) => entry.toString())));

  expect([...names].toSorted()).toEqual([
    'live-session change false',
    'live-session change true',
    'local-session start failure',
    'local-session start success',
    'queued SSH launch failure',
    'queued SSH launch success',
    'window ready'
  ]);
});

test('a later failure can queue a new fallback after a failed local start', () => {
  const {model, real} = setup();
  const sequence = [queueLaunch('failure'), windowReady, runRecovery('failure'), queueLaunch('failure')];

  fc.modelRun(() => ({model, real}), sequence);

  expect(model.recoveryPending).toBe(true);
  expect(real.microtasks).toHaveLength(1);
  expect(model.sshFailures).toBe(2);
  expect(model.localFailures).toBe(1);
});
