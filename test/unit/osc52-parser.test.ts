/** @file Drive the OSC 52 adapter and pane policy through xterm's real parser.
 * Connect createOsc52ProtocolHandler in osc52-protocol.ts to paneClipboard.
 */
import type {Terminal} from '@xterm/xterm';
import {expect, test} from 'bun:test';

import {
  createWindowClipboardConsentLimiter,
  paneClipboard,
  type ClipboardConsentDecision,
  type ClipboardMode
} from '../../lib/utils/osc52';
import {createOsc52ProtocolHandler, encodeReply} from '../../lib/utils/osc52-protocol';
import {createTermClipboardHandler} from '../../lib/utils/term-clipboard-handler';
import type {ClipboardDiagnostic} from '../../lib/utils/osc52-protocol';
import {setupHappyDom} from '../testUtils/happy-dom';

test('frames a semantic clipboard read only at the protocol boundary', () => {
  expect(encodeReply('c', 'fixture')).toEqual({ok: true, value: '\x1B]52;c;Zml4dHVyZQ==\x1B\\'});
});

type ParserHarness = Readonly<{
  writes: string[];
  replies: string[];
  reports: ClipboardDiagnostic[];
  readCount: () => number;
  confirmCount: () => number;
  writeOsc: (request: string) => Promise<void>;
  disposePane: () => void;
  cleanup: () => void;
}>;

type HarnessOptions = Readonly<{
  mode: () => ClipboardMode;
  confirmRead: (signal: AbortSignal) => Promise<ClipboardConsentDecision>;
  readText?: string;
}>;

async function createParserHarness({mode, confirmRead, readText = 'synthetic clipboard text'}: HarnessOptions) {
  const cleanupDom = await setupHappyDom();
  const oldSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', {configurable: true, value: globalThis});

  const {Terminal: XtermTerminal} = await import('@xterm/xterm');
  const terminal: Terminal = new XtermTerminal({cols: 20, rows: 2, allowProposedApi: true});
  const writes: string[] = [];
  const replies: string[] = [];
  const reports: ClipboardDiagnostic[] = [];
  let reads = 0;
  let confirmations = 0;
  const readMode = async () => mode();
  const policy = paneClipboard(
    {
      isActive: () => true,
      mode: readMode,
      confirmRead: (signal) => {
        confirmations++;
        return confirmRead(signal);
      },
      read: async () => {
        reads++;
        return readText;
      },
      now: () => 0
    },
    {
      isActive: () => true,
      mode: readMode,
      write: async (text) => {
        writes.push(text);
      }
    },
    createWindowClipboardConsentLimiter()
  );
  const handler = createOsc52ProtocolHandler({
    policy,
    report: (reason) => reports.push(reason),
    reply: (data) => replies.push(data)
  });
  const registration = terminal.parser.registerOscHandler(52, handler);
  let paneDisposed = false;
  let cleaned = false;

  const disposePane = () => {
    if (paneDisposed) return;
    paneDisposed = true;
    registration.dispose();
    policy.dispose();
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
    reports,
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
    expectedReplies: ['\x1B]52;c;Zml4dHVyZQ==\x1B\\']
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

for (const decision of ['prompt-expired', 'prompt-failed'] as const) {
  test(`the real parser reports ${decision} without reading or replying`, async () => {
    const harness = await createParserHarness({mode: () => 'ask', confirmRead: async () => decision});
    try {
      await harness.writeOsc('c;?');
      expect(harness.reports).toEqual([decision]);
      expect(harness.readCount()).toBe(0);
      expect(harness.replies).toEqual([]);
    } finally {
      harness.cleanup();
    }
  });
}

for (const mode of ['off', 'write', 'ask'] as const) {
  test(`an empty OSC 52 write observes the ${mode} policy for both clipboard selectors`, async () => {
    const harness = await createParserHarness({mode: () => mode, confirmRead: async () => false});
    try {
      await harness.writeOsc('c;');
      await harness.writeOsc(';');
      expect(harness.writes).toEqual(mode === 'off' ? [] : ['', '']);
      const outcome = mode === 'off' ? 'mode-denied' : 'granted';
      expect(harness.reports).toEqual([outcome, outcome]);
      expect(harness.confirmCount()).toBe(0);
      expect(harness.readCount()).toBe(0);
      expect(harness.replies).toEqual([]);
    } finally {
      harness.cleanup();
    }
  });
}

test('malformed and unsupported requests stop at the protocol boundary', async () => {
  const harness = await createParserHarness({mode: () => 'write', confirmRead: async () => true});
  try {
    await harness.writeOsc('p;YQ==');
    await harness.writeOsc('c');
    await harness.writeOsc('c;Zg');
    expect(harness.writes).toEqual([]);
    expect(harness.reports).toEqual(['unsupported-selector', 'malformed-request', 'non-canonical-base64']);
  } finally {
    harness.cleanup();
  }
});

test('a throwing diagnostic sink cannot interrupt a composed clipboard handler', async () => {
  const handler = createTermClipboardHandler({
    uid: 'session',
    limiter: createWindowClipboardConsentLimiter(),
    isActive: () => true,
    getContainer: () => null,
    transport: {
      getMode: async () => 'off',
      readText: async () => 'unused',
      writeText: async () => {},
      sendReply: () => {}
    },
    timer: {now: () => 0, schedule: () => () => {}},
    report: () => {
      throw new Error('diagnostic sink failed');
    }
  });

  try {
    await expect(handler.handler('c;?')).resolves.toBe(true);
  } finally {
    handler.disposable.dispose();
  }
});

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
