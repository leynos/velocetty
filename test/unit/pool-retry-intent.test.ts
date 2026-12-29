/**
 * @file Guard passive WebGL retry observation and optional acquisition intent.
 * Use the real context pool with mounted doubles to prove that visibility sync
 * at capacity leaves a retry detached, while an explicit request can acquire.
 */
import {expect, test} from 'bun:test';
import {environment} from '../testUtils/pool-environment';
import {installPaneInstrumentation} from '../replay/pool-instrumentation';
import {verifyPassiveRetry} from '../replay/pool-recency';

test('public visibility sync observes a pending full-capacity retry before explicit acquisition', () => {
  const {mounted, contender, pool} = environment();
  let retryCalls = 0;
  contender.webglRetryState = {pending: true};
  contender.retryWebGLRenderer = (slots) => {
    retryCalls += 1;
    if (slots.size < slots.maxContexts) contender.ensureWebGLRenderer(slots, 'retry');
  };
  contender.syncRendererForVisibility = () => contender.retryWebGLRenderer?.(pool);
  const instrumentation = installPaneInstrumentation(mounted, {request: {kind: 'acquisition', uid: 'C'}});

  try {
    const passive = instrumentation.observePassiveRetry(contender, pool);
    expect(passive).toEqual({
      supported: true,
      attempted: true,
      attached: false,
      member: false,
      reason: 'observed'
    });
    verifyPassiveRetry(passive);
    expect(retryCalls).toBe(1);
    expect(pool.has('C')).toBe(false);

    instrumentation.ports.requestAcquisition(contender, pool);
    expect(pool.has('C')).toBe(true);
  } finally {
    instrumentation.stop();
  }
});

test('the acquisition observer forwards retry and request intents separately', () => {
  const {mounted, contender, pool} = environment();
  const intents: string[] = [];
  const acquire = contender.ensureWebGLRenderer;
  contender.ensureWebGLRenderer = (slots, intent = 'request') => {
    intents.push(intent);
    if (intent === 'request') acquire.call(contender, slots);
  };
  const instrumentation = installPaneInstrumentation(mounted, {request: {kind: 'acquisition', uid: 'C'}});

  try {
    contender.ensureWebGLRenderer(pool, 'retry');
    expect(pool.has('C')).toBe(false);
    instrumentation.ports.requestAcquisition(contender, pool);
    expect(intents).toEqual(['retry', 'request']);
    expect(pool.has('C')).toBe(true);
  } finally {
    instrumentation.stop();
  }
});

test('the passive verifier catches a retry routed through an explicit request', () => {
  const {mounted, contender, pool} = environment();
  const acquire = contender.ensureWebGLRenderer;
  contender.ensureWebGLRenderer = (slots, intent = 'request') => {
    if (intent === 'request') acquire.call(contender, slots);
  };
  contender.webglRetryState = {pending: true};
  contender.retryWebGLRenderer = (slots) => contender.ensureWebGLRenderer(slots, 'request');
  contender.syncRendererForVisibility = () => contender.retryWebGLRenderer?.(pool);
  const instrumentation = installPaneInstrumentation(mounted, {request: {kind: 'acquisition', uid: 'C'}});

  try {
    const passive = instrumentation.observePassiveRetry(contender, pool);
    expect(passive).toMatchObject({attempted: true, attached: true, member: true});
    expect(() => verifyPassiveRetry(passive)).toThrow('Passive retry claimed a slot');
  } finally {
    instrumentation.stop();
  }
});

test('unsupported and idle retry policies are recorded without visibility synchronization', () => {
  const {mounted, contender, pool} = environment();
  contender.syncRendererForVisibility = () => {
    throw new Error('Unexpected visibility sync');
  };
  contender.webglRetryState = {pending: false};
  contender.retryWebGLRenderer = () => {
    throw new Error('Unexpected retry call');
  };
  const instrumentation = installPaneInstrumentation(mounted, {request: {kind: 'acquisition', uid: 'C'}});
  try {
    contender.webglRetryState = undefined;
    expect(instrumentation.observePassiveRetry(contender, pool)).toMatchObject({
      supported: false,
      attempted: false,
      reason: 'retry-policy-unavailable'
    });
    contender.webglRetryState = {pending: false};
    expect(instrumentation.observePassiveRetry(contender, pool)).toMatchObject({
      supported: true,
      attempted: false,
      reason: 'no-pending-retry'
    });
  } finally {
    instrumentation.stop();
  }
});

test('a no-op sync is not evidence of a passive retry and restores the observer', () => {
  const {mounted, contender, pool} = environment();
  contender.webglRetryState = {pending: true};
  const retry = () => contender.ensureWebGLRenderer(pool, 'retry');
  contender.retryWebGLRenderer = retry;
  contender.syncRendererForVisibility = () => {};
  const instrumentation = installPaneInstrumentation(mounted, {request: {kind: 'acquisition', uid: 'C'}});
  try {
    expect(() => instrumentation.observePassiveRetry(contender, pool)).toThrow('Visibility sync did not invoke retry');
    expect(contender.retryWebGLRenderer).toBe(retry);
  } finally {
    instrumentation.stop();
  }
});
