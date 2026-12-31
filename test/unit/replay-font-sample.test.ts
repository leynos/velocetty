/**
 * @file Verify the temporary font-sample command owns DOM and CDP cleanup.
 * browser-fonts.ts uses the same command to measure a temporary node. The doubles make competing cleanup failures repeatable.
 */
import {expect, spyOn, test} from 'bun:test';
import {z} from 'zod';
import type {Page} from 'playwright';

import {setupHappyDom} from '../testUtils/happy-dom';
import {
  createFontSampleEvaluator,
  withFontSample,
  type FontSampleCdpSession,
  type PlatformFont
} from '../replay/font-sample';

const fontOptions = {fontFamily: 'Bitstream Vera Sans', fontSize: 14};
const platformFonts: PlatformFont[] = [
  {postScriptName: 'BitstreamVeraSans-Roman', familyName: 'Bitstream Vera Sans', isCustomFont: false, glyphCount: 15}
];

function createEvaluator() {
  const page = {
    evaluate: async <Argument, Result>(
      pageFunction: (argument: Argument) => Result | Promise<Result>,
      argument: Argument
    ) => await pageFunction(argument)
  };
  const fakePage = z
    .custom<Page>((candidate) => z.object({evaluate: z.function()}).safeParse(candidate).success)
    .parse(page);
  return createFontSampleEvaluator(fakePage);
}

function createSession(options: {fontFailure?: unknown; detach?: () => Promise<void>} = {}) {
  let detached = false;
  const session: FontSampleCdpSession = {
    enableDom: async () => {},
    enableCss: async () => {},
    getDocument: async () => ({root: {nodeId: 1}}),
    querySelector: async (root, selector) => {
      expect(root).toBe(1);
      expect(document.querySelector(selector)?.id).toBe('baud-font-sample');
      return {nodeId: 2};
    },
    getPlatformFonts: async (nodeId) => {
      expect(nodeId).toBe(2);
      if (options.fontFailure !== undefined) throw options.fontFailure;
      return {fonts: platformFonts};
    },
    detach: async () => {
      detached = true;
      await options.detach?.();
    }
  };
  return {session, detached: () => detached};
}

test('withFontSample mounts, queries and removes the sample on success', async () => {
  const cleanup = await setupHappyDom();
  Object.defineProperty(document, 'fonts', {value: {ready: Promise.resolve()}, configurable: true});
  const original = document.body.innerHTML;
  const evaluate = createEvaluator();
  const sampleSession = createSession();
  try {
    const fonts = await withFontSample({
      evaluate,
      createSession: async () => sampleSession.session,
      fontOptions
    });

    expect(fonts).toEqual(platformFonts);
    expect(document.body.innerHTML).toBe(original);
    expect(sampleSession.detached()).toBe(true);
  } finally {
    cleanup();
  }
});

test('a failed sample removal after a successful query still detaches the session', async () => {
  const cleanup = await setupHappyDom();
  Object.defineProperty(document, 'fonts', {value: {ready: Promise.resolve()}, configurable: true});
  const prototype = Object.getPrototypeOf(document.createElement('span'));
  const originalRemove = Object.getOwnPropertyDescriptor(prototype, 'remove');
  const removeFailure = new Error('font sample removal failed');
  const sampleSession = createSession();
  try {
    Object.defineProperty(prototype, 'remove', {
      configurable: true,
      value: () => {
        throw removeFailure;
      }
    });
    await expect(
      withFontSample({
        evaluate: createEvaluator(),
        createSession: async () => sampleSession.session,
        fontOptions
      })
    ).rejects.toBe(removeFailure);
    expect(sampleSession.detached()).toBe(true);
  } finally {
    if (originalRemove) Object.defineProperty(prototype, 'remove', originalRemove);
    else Reflect.deleteProperty(prototype, 'remove');
    document.body.innerHTML = '';
    cleanup();
  }
});

test('a font readiness failure still removes the mounted sample', async () => {
  const cleanup = await setupHappyDom();
  const readinessFailure = new Error('font readiness failed');
  Object.defineProperty(document, 'fonts', {value: {ready: Promise.reject(readinessFailure)}, configurable: true});
  const original = document.body.innerHTML;
  let sessionCreated = false;

  try {
    const result = withFontSample({
      evaluate: createEvaluator(),
      createSession: async () => {
        sessionCreated = true;
        return createSession().session;
      },
      fontOptions
    });

    await expect(result).rejects.toBe(readinessFailure);
    expect(document.body.innerHTML).toBe(original);
    expect(sessionCreated).toBe(false);
  } finally {
    cleanup();
  }
});

test('a failed removal is reported without replacing the original query error', async () => {
  const cleanup = await setupHappyDom();
  Object.defineProperty(document, 'fonts', {value: {ready: Promise.resolve()}, configurable: true});
  const originalRemove = document.createElement('span');
  const samplePrototype = Object.getPrototypeOf(originalRemove);
  const removeDescriptor = Object.getOwnPropertyDescriptor(samplePrototype, 'remove');
  const queryFailure = new Error('font read failed');
  const removeFailure = new Error('font sample removal failed');
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  const evaluate = createEvaluator();
  const sampleSession = createSession({fontFailure: queryFailure});

  try {
    Object.defineProperty(samplePrototype, 'remove', {
      configurable: true,
      value: () => {
        throw removeFailure;
      }
    });

    const result = withFontSample({
      evaluate,
      createSession: async () => sampleSession.session,
      fontOptions
    });

    await expect(result).rejects.toBe(queryFailure);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('Font sample cleanup failed'), [removeFailure]);
    expect(sampleSession.detached()).toBe(true);
    expect(document.querySelector('#baud-font-sample')).not.toBeNull();
  } finally {
    warning.mockRestore();
    if (removeDescriptor) Object.defineProperty(samplePrototype, 'remove', removeDescriptor);
    else Reflect.deleteProperty(samplePrototype, 'remove');
    document.body.innerHTML = '';
    cleanup();
  }
});
