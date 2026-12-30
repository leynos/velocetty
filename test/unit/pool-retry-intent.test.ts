/**
 * @file Guard passive WebGL retry commands, observations and acquisition intent.
 *
 * Use the real context pool with mounted doubles to prove that a visible sync at
 * capacity leaves a retry detached, that read-only inspection does not sync,
 * and that a later explicit request can acquire a slot.
 */
import {expect, test} from 'bun:test';
import {environment} from '../testUtils/pool-environment';
import {watchAcquisition} from '../replay/pool-acquisition';
import {installPassiveRetry, verifyPassiveRetry, type PassiveRetryCommand} from '../replay/pool-passive-retry';
import {createDescriptorPatcher} from '../replay/pool-descriptor-patch';

const patchPort = () => ({patch: createDescriptorPatcher()});
const passiveRetry = () => installPassiveRetry(patchPort());

test('the passive retry command synchronizes before its outcome is read', () => {
  const {contender, pool} = environment();
  let syncCalls = 0;
  let retryCalls = 0;
  contender.webglRetryState = {pending: true};
  contender.retryWebGLRenderer = (slots) => {
    retryCalls += 1;
    if (slots.size < slots.maxContexts) contender.ensureWebGLRenderer(slots, 'retry');
  };
  contender.syncRendererForVisibility = () => {
    syncCalls += 1;
    contender.retryWebGLRenderer?.(pool);
  };
  const retry = passiveRetry();

  const command = retry.trigger(contender, pool);
  expect(command).toMatchObject({attempted: true, rendererMayMutate: true, reason: 'observed'});
  expect(syncCalls).toBe(1);
  expect(retryCalls).toBe(1);

  const observation = retry.read(command);
  expect(observation).toEqual({
    supported: true,
    attempted: true,
    attached: false,
    member: false,
    reason: 'observed'
  });
  verifyPassiveRetry(observation);
  expect(pool.has('C')).toBe(false);

  contender.ensureWebGLRenderer(pool, 'request');
  expect(pool.has('C')).toBe(true);
});

test('the passive observation is read-only', () => {
  const {contender, pool} = environment();
  const calls = {sync: 0, ensure: 0, retry: 0};
  contender.syncRendererForVisibility = () => {
    calls.sync += 1;
    throw new Error('Unexpected visibility sync');
  };
  contender.ensureWebGLRenderer = () => {
    calls.ensure += 1;
    throw new Error('Unexpected renderer acquisition');
  };
  contender.retryWebGLRenderer = () => {
    calls.retry += 1;
    throw new Error('Unexpected retry invocation');
  };
  const command: PassiveRetryCommand = {
    supported: true,
    attempted: false,
    rendererMayMutate: true,
    reason: 'no-pending-retry',
    contender,
    pool
  };

  expect(passiveRetry().read(command)).toEqual({
    supported: true,
    attempted: false,
    attached: false,
    member: false,
    reason: 'no-pending-retry'
  });
  expect(calls).toEqual({sync: 0, ensure: 0, retry: 0});
});

test('the acquisition observer forwards retry and request intents separately', () => {
  const {mounted, contender, pool} = environment();
  const intents: string[] = [];
  const acquire = contender.ensureWebGLRenderer;
  contender.ensureWebGLRenderer = (slots, intent = 'request') => {
    intents.push(intent);
    if (intent === 'request') acquire.call(contender, slots);
  };
  const acquisition = watchAcquisition(mounted, {uid: 'C', ...patchPort()});

  try {
    contender.ensureWebGLRenderer(pool, 'retry');
    expect(pool.has('C')).toBe(false);
    contender.ensureWebGLRenderer(pool, 'request');
    expect(intents).toEqual(['retry', 'request']);
    expect(pool.has('C')).toBe(true);
    expect(acquisition.read()).toMatchObject({uid: 'C'});
  } finally {
    acquisition.stop();
  }
});

test('the passive verifier catches a retry routed through an explicit request', () => {
  const {contender, pool} = environment();
  const acquire = contender.ensureWebGLRenderer;
  contender.ensureWebGLRenderer = (slots, intent = 'request') => {
    if (intent === 'request') acquire.call(contender, slots);
  };
  contender.webglRetryState = {pending: true};
  contender.retryWebGLRenderer = (slots) => contender.ensureWebGLRenderer(slots, 'request');
  contender.syncRendererForVisibility = () => contender.retryWebGLRenderer?.(pool);
  const retry = passiveRetry();

  const passive = retry.read(retry.trigger(contender, pool));
  expect(passive).toMatchObject({attempted: true, attached: true, member: true});
  expect(() => verifyPassiveRetry(passive)).toThrow('Passive retry claimed a slot');
});

test('unsupported and idle retry policies do not synchronize visibility', () => {
  const {contender, pool} = environment();
  contender.syncRendererForVisibility = () => {
    throw new Error('Unexpected visibility sync');
  };
  contender.webglRetryState = {pending: false};
  contender.retryWebGLRenderer = () => {
    throw new Error('Unexpected retry call');
  };
  const retry = passiveRetry();

  contender.webglRetryState = undefined;
  expect(retry.read(retry.trigger(contender, pool))).toMatchObject({
    supported: false,
    attempted: false,
    reason: 'retry-policy-unavailable'
  });
  contender.webglRetryState = {pending: false};
  expect(retry.read(retry.trigger(contender, pool))).toMatchObject({
    supported: true,
    attempted: false,
    reason: 'no-pending-retry'
  });
});

test('a no-op sync is not evidence of a passive retry and restores the retry method', () => {
  const {contender, pool} = environment();
  contender.webglRetryState = {pending: true};
  const retry = () => contender.ensureWebGLRenderer(pool, 'retry');
  contender.retryWebGLRenderer = retry;
  contender.syncRendererForVisibility = () => {};

  expect(() => passiveRetry().trigger(contender, pool)).toThrow('Visibility sync did not invoke retry');
  expect(contender.retryWebGLRenderer).toBe(retry);
});
