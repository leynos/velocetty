/** @file Apply permission, consent, and lifetime rules to clipboard operations.
 * paneClipboard uses the consent limiter from osc52-limiter.ts and exposes
 * ClipboardPolicyPort from osc52-types.ts to term-clipboard-handler.ts.
 */
import type {
  ClipboardPolicyOutcome,
  ClipboardFailure,
  ClipboardMode,
  ClipboardReadReplyPort,
  ClipboardResult
} from './osc52-types';
import type {
  ClipboardActivityPort,
  ClipboardClockPort,
  ClipboardConsentLimiter,
  ClipboardConsentPort
} from './osc52-limiter';

export type {
  ClipboardPolicyOutcome,
  ClipboardFailure,
  ClipboardConsentDecision,
  ClipboardMode,
  ClipboardResult
} from './osc52-types';
export {createWindowClipboardConsentLimiter, OSC52_PROMPT_TIMEOUT_MS} from './osc52-limiter';
export type {
  ClipboardActivityPort,
  ClipboardClockPort,
  ClipboardConsentLimiter,
  ClipboardConsentPort
} from './osc52-limiter';

/** Reads the current mode for a clipboard operation. */
export type ClipboardModePort = Readonly<{mode: () => Promise<ClipboardMode>}>;

/** Reads host clipboard text after the pane has been approved. */
export type ClipboardReadPort = Readonly<{read: () => Promise<string>}>;

/** Writes plain text from the terminal to the host clipboard. */
export type ClipboardWritePort = Readonly<{write: (text: string) => Promise<void>}>;

/** Ports used only by the explicit consent, read, and pane-reply operation. */
export type ClipboardReadReplyPorts = ClipboardModePort &
  ClipboardClockPort &
  ClipboardActivityPort &
  ClipboardConsentPort &
  ClipboardReadPort;

/** Ports used only by the terminal-to-host clipboard write operation. */
export type ClipboardWritePorts = ClipboardModePort & ClipboardActivityPort & ClipboardWritePort;
type GateResult = ClipboardResult<void>;
const allowed = (): GateResult => ({ok: true, value: undefined});
const denied = (reason: ClipboardFailure): GateResult => ({ok: false, reason});

/** Reads pane activity without reporting or changing policy state. */
function isPaneActive(ports: ClipboardActivityPort): boolean {
  return ports.isActive();
}

/** Reads pane lifetime without reporting or changing policy state. */
function isDisposed(signal: AbortSignal): boolean {
  return signal.aborted;
}

function isClipboardMode(value: unknown): value is ClipboardMode {
  return value === 'off' || value === 'write' || value === 'ask';
}

async function readMode(ports: ClipboardModePort): Promise<ClipboardResult<ClipboardMode>> {
  try {
    const value: unknown = await ports.mode();
    return isClipboardMode(value) ? {ok: true, value} : {ok: false, reason: 'mode-denied'};
  } catch {
    return {ok: false, reason: 'port-failure'};
  }
}

function paneActivity(ports: ClipboardActivityPort): GateResult {
  try {
    return isPaneActive(ports) ? allowed() : denied('pane-inactive');
  } catch {
    return denied('port-failure');
  }
}

/** Check lifetime synchronously in the same turn as the effect, including after mode IPC. */
function canUsePane(ports: ClipboardActivityPort, signal: AbortSignal): GateResult {
  return isDisposed(signal) ? denied('pane-disposed') : paneActivity(ports);
}

function canContinueQuery(
  ports: ClipboardActivityPort,
  signal: AbortSignal,
  mode: ClipboardResult<ClipboardMode>
): GateResult {
  const activity = canUsePane(ports, signal);
  if (!activity.ok) return activity;
  if (!mode.ok) return mode;
  return mode.value === 'ask' ? allowed() : denied('mode-denied');
}

async function replyWithApprovedClipboardText(
  ports: ClipboardReadReplyPorts,
  signal: AbortSignal,
  allowPrompt: ClipboardConsentLimiter,
  reply: ClipboardReadReplyPort
): Promise<ClipboardPolicyOutcome> {
  const eligible = canUsePane(ports, signal);
  const initialGate = eligible.ok ? canContinueQuery(ports, signal, await readMode(ports)) : eligible;
  if (!initialGate.ok) {
    return initialGate.reason;
  }

  const consent = await allowPrompt(ports, signal);
  if (!consent.ok) return consent.reason;
  if (consent.value !== true) return 'prompt-refused';

  const finalGate = canContinueQuery(ports, signal, await readMode(ports));
  if (!finalGate.ok) return finalGate.reason;

  let text: string;
  try {
    text = await ports.read();
  } catch {
    return 'port-failure';
  }

  const replyGate = canContinueQuery(ports, signal, await readMode(ports));
  if (!replyGate.ok) return replyGate.reason;
  try {
    reply(text);
  } catch {
    return 'port-failure';
  }
  return 'granted';
}

async function writeClipboard(
  ports: ClipboardWritePorts,
  signal: AbortSignal,
  text: string
): Promise<ClipboardPolicyOutcome> {
  const activity = canUsePane(ports, signal);
  if (!activity.ok) return activity.reason;

  const mode = await readMode(ports);
  if (!mode.ok) return mode.reason;
  if (mode.value === 'off') return 'mode-denied';
  const current = canUsePane(ports, signal);
  if (!current.ok) return current.reason;

  try {
    await ports.write(text);
  } catch {
    return 'port-failure';
  }
  return 'granted';
}

/** Registers purpose-shaped clipboard operations and aborts consent on disposal. */
export function paneClipboard(
  readReplyPorts: ClipboardReadReplyPorts,
  writePorts: ClipboardWritePorts,
  allowPrompt: ClipboardConsentLimiter
) {
  const lifetime = new AbortController();
  const {signal} = lifetime;

  return {
    replyWithApprovedClipboardText: (reply: ClipboardReadReplyPort) =>
      replyWithApprovedClipboardText(readReplyPorts, signal, allowPrompt, reply),
    write: (text: string) => writeClipboard(writePorts, signal, text),
    dispose: () => lifetime.abort()
  };
}
