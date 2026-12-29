/**
 * @file Apply the per-pane OSC 52 clipboard policy.
 * `paneClipboard` checks mode, activity and lifetime around protocol work;
 * `promptLimiter` owns the shared consent cooldown and overlap guard. Narrow
 * ports are composed here and wired by `lib/components/term.tsx`. Protocol
 * parsing and bounded UTF-8/base64 conversion live in `osc52-protocol.ts`,
 * while the consent port is implemented by `osc52-prompt.ts`. No clipboard
 * payload is included in diagnostic reports.
 */
import type {
  ClipboardDiagnostic,
  ClipboardMode,
  ClipboardReply,
  ClipboardRequest,
  ClipboardResult
} from './osc52-types';

export type {
  ClipboardDiagnostic,
  ClipboardFailure,
  ClipboardMode,
  ClipboardReply,
  ClipboardRequest,
  ClipboardResult
} from './osc52-types';

/** Owns request parsing and bounded clipboard text conversion. */
export type ClipboardProtocolPort = Readonly<{
  decode: (request: ClipboardRequest) => ClipboardResult<string>;
  encode: (text: string) => ClipboardResult<string>;
  parseRequest: (data: string) => ClipboardResult<ClipboardRequest>;
}>;

/** How long a consent dialog may remain open before it is denied. */
export const OSC52_PROMPT_TIMEOUT_MS = 10_000;

/** Reads the current mode for the pane that received the protocol request. */
export type ClipboardModePort = Readonly<{mode: () => Promise<ClipboardMode>}>;

/** Presents one explicit consent request. */
export type ClipboardConsentPort = Readonly<{confirmRead: (signal: AbortSignal) => Promise<boolean>}>;

/** Supplies monotonic time to the shared prompt limiter. */
export type ClipboardClockPort = Readonly<{now: () => number}>;

/** Reports whether the requesting pane may still act. */
export type ClipboardActivityPort = Readonly<{isActive?: () => boolean}>;

/** Reports only fixed, payload-free clipboard outcome codes. */
export type ClipboardReporterPort = Readonly<{report?: (reason: ClipboardDiagnostic) => void}>;

/** Reads host clipboard text after the pane has been approved. */
export type ClipboardReadPort = Readonly<{read: () => Promise<string>}>;

/** Writes decoded terminal text to the host clipboard. */
export type ClipboardWritePort = Readonly<{write: (text: string) => Promise<void>}>;

/** Sends a private OSC response to the requesting pane. */
export type ClipboardReplyPort = Readonly<{reply: (reply: ClipboardReply) => void}>;

/** Ports composed at the pane boundary; policy helpers accept narrower subsets. */
export type ClipboardPorts = ClipboardModePort &
  ClipboardProtocolPort &
  ClipboardConsentPort &
  ClipboardClockPort &
  ClipboardActivityPort &
  ClipboardReporterPort &
  ClipboardReadPort &
  ClipboardWritePort &
  ClipboardReplyPort;

type PromptLimiterPorts = ClipboardConsentPort & ClipboardClockPort & ClipboardActivityPort & ClipboardReporterPort;
type PromptLimiter = (ports: PromptLimiterPorts, signal: AbortSignal) => Promise<boolean>;
type CooldownState = {nextAllowedAt: number; isPending: boolean};
type PromptDecision = Readonly<{accepted: boolean; failed: boolean}>;

const cooldownMs = 10_000;

function reportOutcome(ports: Pick<ClipboardPorts, 'report'>, reason: ClipboardDiagnostic): void {
  try {
    ports.report?.(reason);
  } catch {
    // Diagnostics must not interrupt a clipboard permission decision.
  }
}

function isPaneActive(ports: Pick<ClipboardPorts, 'isActive' | 'report'>): boolean {
  if (!ports.isActive) return true;
  try {
    if (ports.isActive()) return true;
    reportOutcome(ports, 'pane-inactive');
  } catch {
    reportOutcome(ports, 'port-failure');
  }
  return false;
}

function isDisposed(signal: AbortSignal, ports: Pick<ClipboardPorts, 'report'>): boolean {
  if (!signal.aborted) return false;
  reportOutcome(ports, 'pane-disposed');
  return true;
}

function isClipboardMode(value: unknown): value is ClipboardMode {
  return value === 'off' || value === 'write' || value === 'ask';
}

async function readMode(ports: Pick<ClipboardPorts, 'mode' | 'report'>): Promise<ClipboardMode | undefined> {
  try {
    const value: unknown = await ports.mode();
    if (isClipboardMode(value)) return value;
    reportOutcome(ports, 'mode-denied');
  } catch {
    reportOutcome(ports, 'port-failure');
  }
}

/** A pure cooldown check; only an explicit accepted prompt records a new window. */
function canPrompt(state: CooldownState, now: number): boolean {
  return !state.isPending && now >= state.nextAllowedAt;
}

/** Records the next eligible prompt after the current decision has closed. */
function recordPrompt(state: CooldownState, now: number): void {
  state.nextAllowedAt = now + cooldownMs;
}

function readClock(ports: ClipboardClockPort & ClipboardReporterPort): number | undefined {
  try {
    return ports.now();
  } catch {
    reportOutcome(ports, 'port-failure');
    return undefined;
  }
}

async function presentPrompt(
  state: CooldownState,
  ports: PromptLimiterPorts,
  signal: AbortSignal
): Promise<PromptDecision> {
  state.isPending = true;
  let accepted = false;
  let failed = false;
  try {
    accepted = await ports.confirmRead(signal);
  } catch {
    failed = true;
    reportOutcome(ports, 'port-failure');
  } finally {
    state.isPending = false;
    if (!signal.aborted && isPaneActive(ports)) {
      const completedAt = readClock(ports);
      if (completedAt !== undefined) recordPrompt(state, completedAt);
    }
  }
  return {accepted, failed};
}

function canBeginPrompt(state: CooldownState, ports: PromptLimiterPorts, signal: AbortSignal): boolean {
  if (isDisposed(signal, ports) || !isPaneActive(ports)) return false;
  const now = readClock(ports);
  if (now === undefined) return false;
  if (canPrompt(state, now)) return true;
  reportOutcome(ports, 'prompt-rate-limited');
  return false;
}

function finishDecision(decision: PromptDecision, ports: PromptLimiterPorts, signal: AbortSignal): boolean {
  if (isDisposed(signal, ports) || !isPaneActive(ports)) return false;
  if (decision.accepted) reportOutcome(ports, 'granted');
  else if (!decision.failed) reportOutcome(ports, 'prompt-refused');
  return decision.accepted;
}

async function runPromptLimiter(
  state: CooldownState,
  ports: PromptLimiterPorts,
  signal: AbortSignal
): Promise<boolean> {
  if (!canBeginPrompt(state, ports, signal)) return false;
  return finishDecision(await presentPrompt(state, ports, signal), ports, signal);
}

/** Shares a ten-second prompt cooldown while refusing overlapping pane prompts. */
export function promptLimiter(): PromptLimiter {
  const state: CooldownState = {nextAllowedAt: Number.NEGATIVE_INFINITY, isPending: false};
  return (ports, signal) => runPromptLimiter(state, ports, signal);
}

async function canContinueQuery(ports: ClipboardPorts, signal: AbortSignal): Promise<boolean> {
  if (isDisposed(signal, ports) || !isPaneActive(ports)) return false;
  const mode = await readMode(ports);
  if (mode === 'ask') return true;
  if (mode !== undefined) reportOutcome(ports, 'mode-denied');
  return false;
}

async function canReadClipboard(
  ports: ClipboardPorts,
  signal: AbortSignal,
  allowPrompt: PromptLimiter
): Promise<boolean> {
  if (!(await canContinueQuery(ports, signal))) return false;
  if (!(await allowPrompt(ports, signal))) return false;
  return canContinueQuery(ports, signal);
}

async function readEncodedClipboard(
  ports: ClipboardPorts,
  signal: AbortSignal
): Promise<ClipboardResult<string> | undefined> {
  if (isDisposed(signal, ports) || !isPaneActive(ports)) return;
  try {
    return ports.encode(await ports.read());
  } catch {
    reportOutcome(ports, 'port-failure');
  }
}

async function sendReply(ports: ClipboardPorts, signal: AbortSignal, reply: ClipboardReply): Promise<void> {
  if (!(await canContinueQuery(ports, signal))) return;
  if (isDisposed(signal, ports) || !isPaneActive(ports)) return;
  try {
    ports.reply(reply);
  } catch {
    reportOutcome(ports, 'port-failure');
  }
}

async function query(
  ports: ClipboardPorts,
  signal: AbortSignal,
  allowPrompt: PromptLimiter,
  request: ClipboardRequest
): Promise<void> {
  if (!(await canReadClipboard(ports, signal, allowPrompt))) return;
  const encoded = await readEncodedClipboard(ports, signal);
  if (encoded === undefined) return;
  if (!encoded.ok) {
    reportOutcome(ports, encoded.reason);
    return;
  }
  await sendReply(ports, signal, {selector: request.selector, payload: encoded.value});
}

async function writeClipboard(ports: ClipboardPorts, signal: AbortSignal, request: ClipboardRequest): Promise<void> {
  if (isDisposed(signal, ports)) return;
  const mode = await readMode(ports);
  if (isDisposed(signal, ports)) return;
  if (mode !== 'write' && mode !== 'ask') {
    if (mode !== undefined) reportOutcome(ports, 'mode-denied');
    return;
  }

  const decoded = ports.decode(request);
  if (!decoded.ok) {
    reportOutcome(ports, decoded.reason);
    return;
  }

  try {
    if (isDisposed(signal, ports)) return;
    await ports.write(decoded.value);
  } catch {
    reportOutcome(ports, 'port-failure');
  }
}

/** Registers one pane's OSC 52 policy and aborts pending consent on disposal. */
export function paneClipboard(ports: ClipboardPorts, allowPrompt: PromptLimiter) {
  const lifetime = new AbortController();
  const {signal} = lifetime;

  async function handle(data: string): Promise<boolean> {
    if (isDisposed(signal, ports)) return true;
    const parsed = ports.parseRequest(data);
    if (!parsed.ok) {
      reportOutcome(ports, parsed.reason);
      return true;
    }

    await (parsed.value.payload === '?'
      ? query(ports, signal, allowPrompt, parsed.value)
      : writeClipboard(ports, signal, parsed.value));
    return true;
  }

  return {handle, dispose: () => lifetime.abort()};
}
