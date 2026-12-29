/** @file Drive pane clipboard policy through the packaged xterm OSC parser. */
import type {Terminal} from '@xterm/xterm';
import {expect, test} from 'bun:test';

import {paneClipboard, promptLimiter, type ClipboardMode} from '../../lib/utils/osc52';
import {decode, encode, formatReply, parseRequest} from '../../lib/utils/osc52-protocol';
import type {ClipboardReply} from '../../lib/utils/osc52-types';
import {setupHappyDom} from '../testUtils/happy-dom';

const protocol = {decode, encode, parseRequest};

test('formats a domain reply as OSC 52 only at the protocol boundary', () => {
  expect(formatReply({selector: 'c', payload: 'Zml4dHVyZQ=='})).toBe('\x1B]52;c;Zml4dHVyZQ==\x1B\\');
});

type ParserHarness = Readonly<{
  writes: string[];
  replies: ClipboardReply[];
  readCount: () => number;
  confirmCount: () => number;
  writeOsc: (request: string) => Promise<void>;
  disposePane: () => void;
  cleanup: () => void;
}>;

type HarnessOptions = Readonly<{
  mode: () => ClipboardMode;
  confirmRead: (signal: AbortSignal) => Promise<boolean>;
  readText?: string;
}>;

async function createParserHarness({mode, confirmRead, readText = 'synthetic clipboard text'}: HarnessOptions) {
  const cleanupDom = await setupHappyDom();
  const oldSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', {configurable: true, value: globalThis});

  const {Terminal: XtermTerminal} = await import('@xterm/xterm');
  const terminal: Terminal = new XtermTerminal({cols: 20, rows: 2, allowProposedApi: true});
  const writes: string[] = [];
  const replies: ClipboardReply[] = [];
  let reads = 0;
  let confirmations = 0;
  const pane = paneClipboard(
    {
      ...protocol,
      mode: async () => mode(),
      confirmRead: (signal) => {
        confirmations++;
        return confirmRead(signal);
      },
      read: async () => {
        reads++;
        return readText;
      },
      write: async (text) => {
        writes.push(text);
      },
      reply: (reply) => replies.push(reply),
      now: () => 0
    },
    promptLimiter()
  );
  const registration = terminal.parser.registerOscHandler(52, pane.handle);
  let paneDisposed = false;
  let cleaned = false;

  const disposePane = () => {
    if (paneDisposed) return;
    paneDisposed = true;
    registration.dispose();
    pane.dispose();
  };
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    disposePane();
    terminal.dispose();
    if (oldSelf) Object.defineProperty(globalThis, 'self', oldSelf);
    else Reflect.deleteProperty(globalThis, 'self');
    cleanupDom();
  };
  const harness: ParserHarness = {
    writes,
    replies,
    readCount: () => reads,
    confirmCount: () => confirmations,
    writeOsc: (request) => new Promise<void>((resolve) => terminal.write(`\x1B]52;${request}\x1B\\`, resolve)),
    disposePane,
    cleanup
  };
  return harness;
}

const consentScenarios = [
  {
    name: 'the real parser sends a denied query through policy without reading',
    mode: 'off',
    approved: true,
    readText: 'synthetic clipboard text',
    expectedConfirmations: 0,
    expectedReads: 0,
    expectedReplies: []
  },
  {
    name: 'the real parser respects a refused consent decision',
    mode: 'ask',
    approved: false,
    readText: 'synthetic clipboard text',
    expectedConfirmations: 1,
    expectedReads: 0,
    expectedReplies: []
  },
  {
    name: 'the real parser replies only after synthetic consent',
    mode: 'ask',
    approved: true,
    readText: 'fixture',
    expectedConfirmations: 1,
    expectedReads: 1,
    expectedReplies: [{selector: 'c', payload: 'Zml4dHVyZQ=='}]
  }
] as const;

for (const scenario of consentScenarios) {
  test(scenario.name, async () => {
    const harness = await createParserHarness({
      mode: () => scenario.mode,
      confirmRead: async () => scenario.approved,
      readText: scenario.readText
    });
    try {
      await harness.writeOsc('c;?');
      expect(harness.confirmCount()).toBe(scenario.expectedConfirmations);
      expect(harness.readCount()).toBe(scenario.expectedReads);
      expect(harness.replies).toEqual([...scenario.expectedReplies]);
    } finally {
      harness.cleanup();
    }
  });
}

test('disposing a pane unregisters its OSC handler and cancels pending consent', async () => {
  const promptStarted = Promise.withResolvers<void>();
  const harness = await createParserHarness({
    mode: () => 'ask',
    confirmRead: (signal) =>
      new Promise<boolean>((resolve) => {
        signal.addEventListener('abort', () => resolve(true), {once: true});
        promptStarted.resolve();
      })
  });
  try {
    const pendingWrite = harness.writeOsc('c;?');
    await promptStarted.promise;
    harness.disposePane();
    await pendingWrite;
    await harness.writeOsc('c;?');
    expect(harness.confirmCount()).toBe(1);
    expect(harness.readCount()).toBe(0);
    expect(harness.replies).toEqual([]);
  } finally {
    harness.cleanup();
  }
});
