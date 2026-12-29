/** @file Apply permission, consent, and lifetime rules to clipboard operations. */
import type {
  ClipboardDiagnostic,
  ClipboardFailure,
  ClipboardMode,
  ClipboardReadReplyPort,
  ClipboardResult
} from './osc52-types';

export type {ClipboardDiagnostic, ClipboardFailure, ClipboardMode, ClipboardResult} from './osc52-types';

/** Reads the current mode for a clipboard operation. */
export type ClipboardModePort = Readonly<{mode: () => Promise<ClipboardMode>}>;

/** Presents one explicit consent request. */
export type ClipboardConsentPort = Readonly<{confirmRead: (signal: AbortSignal) => Promise<boolean>}>;

/** Supplies monotonic time to the shared prompt limiter. */
export type ClipboardClockPort = Readonly<{now: () => number}>;

/** Reports whether the requesting pane may still act. */
export type ClipboardActivityPort = Readonly<{isActive?: () => boolean}>;

/** Reports fixed, payload-free domain outcomes. */
export type ClipboardReporterPort = Readonly<{report?: (reason: ClipboardDiagnostic) => void}>;

/** Reads host clipboard text after the pane has been approved. */
export type ClipboardReadPort = Readonly<{read: () => Promise<string>}>;

/** Writes plain text from the terminal to the host clipboard. */
export type ClipboardWritePort = Readonly<{write: (text: string) => Promise<void>}>;

/** Ports used only by the explicit consent, read, and pane-reply operation. */
export type ClipboardReadReplyPorts = ClipboardModePort &
  ClipboardConsentPort &
  ClipboardClockPort &
  ClipboardActivityPort &
  ClipboardReporterPort &
  ClipboardReadPort;

/** Ports used only by the terminal-to-host clipboard write operation. */
export type ClipboardWritePorts = ClipboardModePort &
  ClipboardActivityPort &
  ClipboardReporterPort &
  ClipboardWritePort;

type PromptLimiterPorts = ClipboardConsentPort & ClipboardClockPort & ClipboardActivityPort & ClipboardReporterPort;
export type ClipboardConsentLimiter = (
  ports: PromptLimiterPorts,
  signal: AbortSignal
) => Promise<ClipboardResult<boolean>>;
type CooldownState = {nextAllowedAt: number; isPending: boolean};
type GateResult = ClipboardResult<void>;
type PromptDecision = Readonly<{accepted: boolean; consentFailed: boolean; clockFailed: boolean}>;

/** How long a consent dialog may remain open before it is denied. */
export const OSC52_PROMPT_TIMEOUT_MS = 10_000;

const cooldownMs = 10_000;
const allowed = (): GateResult => ({ok: true, value: undefined});
const denied = (reason: ClipboardFailure): GateResult => ({ok: false, reason});

function reportClipboardOutcome(ports: ClipboardReporterPort, reason: ClipboardDiagnostic): void {
  try {
    ports.report?.(reason);
  } catch {
    // Diagnostics must not interrupt a clipboard permission decision.
  }
}

/** Reads pane activity without reporting or changing policy state. */
function isPaneActive(ports: ClipboardActivityPort): boolean {
  return ports.isActive?.() ?? true;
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

/** A pure cooldown check; only an explicit accepted prompt records a new window. */
function canPrompt(state: CooldownState, now: number): boolean {
  return !state.isPending && now >= state.nextAllowedAt;
}

/** Records the next eligible prompt after the current decision has closed. */
function recordPrompt(state: CooldownState, now: number): void {
  state.nextAllowedAt = now + cooldownMs;
}

function readClock(ports: ClipboardClockPort): ClipboardResult<number> {
  try {
    const now = ports.now();
    return Number.isFinite(now) ? {ok: true, value: now} : {ok: false, reason: 'port-failure'};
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

/** Checks prompt eligibility and returns the reason without reporting it. */
function canBeginPrompt(
  state: CooldownState,
  ports: ClipboardActivityPort & ClipboardClockPort,
  signal: AbortSignal
): GateResult {
  if (isDisposed(signal)) return denied('pane-disposed');
  const activity = paneActivity(ports);
  if (!activity.ok) return activity;

  const now = readClock(ports);
  if (!now.ok) return now;
  return canPrompt(state, now.value) ? allowed() : denied('prompt-rate-limited');
}

async function presentPrompt(
  state: CooldownState,
  ports: ClipboardConsentPort & ClipboardClockPort,
  signal: AbortSignal
): Promise<PromptDecision> {
  state.isPending = true;
  let accepted = false;
  let consentFailed = false;
  let clockFailed = false;
  try {
    accepted = await ports.confirmRead(signal);
  } catch {
    consentFailed = true;
  } finally {
    state.isPending = false;
    if (!isDisposed(signal)) {
      const completedAt = readClock(ports);
      if (completedAt.ok) recordPrompt(state, completedAt.value);
      else clockFailed = true;
    }
  }
  return {accepted, consentFailed, clockFailed};
}

/** Rechecks pane lifetime and activity after a consent decision. */
function finishDecision(
  decision: PromptDecision,
  ports: ClipboardActivityPort,
  signal: AbortSignal
): ClipboardResult<boolean> {
  if (isDisposed(signal)) return {ok: false, reason: 'pane-disposed'};
  const activity = paneActivity(ports);
  if (!activity.ok) return activity;
  if (decision.consentFailed) return {ok: false, reason: 'port-failure'};
  return {ok: true, value: decision.accepted};
}

async function runPromptLimiter(
  state: CooldownState,
  ports: PromptLimiterPorts,
  signal: AbortSignal
): Promise<ClipboardResult<boolean>> {
  const eligibility = canBeginPrompt(state, ports, signal);
  if (!eligibility.ok) {
    reportClipboardOutcome(ports, eligibility.reason);
    return eligibility;
  }

  const decision = await presentPrompt(state, ports, signal);
  if (decision.clockFailed) reportClipboardOutcome(ports, 'port-failure');
  const result = finishDecision(decision, ports, signal);
  if (!result.ok) {
    reportClipboardOutcome(ports, result.reason);
    return result;
  }

  if (!result.value) {
    const refusal = {ok: false, reason: 'prompt-refused'} as const;
    reportClipboardOutcome(ports, refusal.reason);
    return refusal;
  }
  reportClipboardOutcome(ports, 'granted');
  return result;
}

/** Creates the single window-wide consent budget shared by its terminal panes. */
export function createWindowClipboardConsentLimiter(): ClipboardConsentLimiter {
  const state: CooldownState = {nextAllowedAt: Number.NEGATIVE_INFINITY, isPending: false};
  return (ports, signal) => runPromptLimiter(state, ports, signal);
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
): Promise<void> {
  const eligible = canUsePane(ports, signal);
  const initialGate = eligible.ok ? canContinueQuery(ports, signal, await readMode(ports)) : eligible;
  if (!initialGate.ok) {
    reportClipboardOutcome(ports, initialGate.reason);
    return;
  }

  const consent = await allowPrompt(ports, signal);
  if (!consent.ok) return;

  const finalGate = canContinueQuery(ports, signal, await readMode(ports));
  if (!finalGate.ok) {
    reportClipboardOutcome(ports, finalGate.reason);
    return;
  }

  let text: string;
  try {
    text = await ports.read();
  } catch {
    reportClipboardOutcome(ports, 'port-failure');
    return;
  }

  const replyGate = canContinueQuery(ports, signal, await readMode(ports));
  if (!replyGate.ok) {
    reportClipboardOutcome(ports, replyGate.reason);
    return;
  }
  try {
    reply(text);
  } catch {
    reportClipboardOutcome(ports, 'port-failure');
  }
}

async function writeClipboard(ports: ClipboardWritePorts, signal: AbortSignal, text: string): Promise<void> {
  const activity = canUsePane(ports, signal);
  if (!activity.ok) {
    reportClipboardOutcome(ports, activity.reason);
    return;
  }

  const mode = await readMode(ports);
  if (!mode.ok) {
    reportClipboardOutcome(ports, mode.reason);
    return;
  }
  if (mode.value === 'off') {
    reportClipboardOutcome(ports, 'mode-denied');
    return;
  }
  const current = canUsePane(ports, signal);
  if (!current.ok) {
    reportClipboardOutcome(ports, current.reason);
    return;
  }

  try {
    await ports.write(text);
  } catch {
    reportClipboardOutcome(ports, 'port-failure');
  }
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
