/** @file Share the OSC 52 consent cooldown across terminal panes.
 * createWindowClipboardConsentLimiter shares cooldown state across the
 * paneClipboard instances in osc52.ts using an injected ClipboardClockPort.
 */
import type {ClipboardConsentDecision, ClipboardFailure, ClipboardResult} from './osc52-types';

/** Presents one explicit consent request. */
export type ClipboardConsentPort = Readonly<{
  confirmRead: (signal: AbortSignal) => Promise<ClipboardConsentDecision>;
}>;

/** Supplies monotonic time to the shared prompt limiter. */
export type ClipboardClockPort = Readonly<{now: () => number}>;

/** Reports whether the requesting pane may still act. */
export type ClipboardActivityPort = Readonly<{isActive: () => boolean}>;

type PromptLimiterPorts = ClipboardConsentPort & ClipboardClockPort & ClipboardActivityPort;
type CooldownState = {nextAllowedAt: number; isPending: boolean};
type GateResult = ClipboardResult<void>;
type PromptDecision = Readonly<{
  decision: ClipboardConsentDecision;
  consentFailed: boolean;
  clockFailed: boolean;
}>;

/** How long a consent dialog may remain open before it is denied. */
export const OSC52_PROMPT_TIMEOUT_MS = 10_000;

const cooldownMs = 10_000;
const allowed = (): GateResult => ({ok: true, value: undefined});
const denied = (reason: ClipboardFailure): GateResult => ({ok: false, reason});

/** Reads pane activity without changing the shared prompt budget. */
function paneActivity(ports: ClipboardActivityPort): GateResult {
  try {
    const isActive = ports.isActive();
    return isActive ? allowed() : denied('pane-inactive');
  } catch {
    return denied('port-failure');
  }
}

/** Reads the monotonic clock without changing the shared prompt budget. */
function readClock(ports: ClipboardClockPort): ClipboardResult<number> {
  try {
    const now = ports.now();
    return Number.isFinite(now) ? {ok: true, value: now} : {ok: false, reason: 'port-failure'};
  } catch {
    return {ok: false, reason: 'port-failure'};
  }
}

/** A pure cooldown check; only a completed prompt records a new window. */
function canPrompt(state: CooldownState, now: number): boolean {
  return !state.isPending && now >= state.nextAllowedAt;
}

/** Records the next eligible prompt after the current decision has closed. */
function recordPrompt(state: CooldownState, now: number): void {
  state.nextAllowedAt = now + cooldownMs;
}

function canBeginPrompt(
  state: CooldownState,
  ports: ClipboardActivityPort & ClipboardClockPort,
  signal: AbortSignal
): GateResult {
  if (signal.aborted) return denied('pane-disposed');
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
  let decision: ClipboardConsentDecision = false;
  let consentFailed = false;
  let clockFailed = false;
  try {
    decision = await ports.confirmRead(signal);
  } catch {
    consentFailed = true;
  } finally {
    state.isPending = false;
    // Closing a pane dismisses its prompt but the cooldown belongs to the window.
    const completedAt = readClock(ports);
    if (completedAt.ok) recordPrompt(state, completedAt.value);
    else clockFailed = true;
  }
  return {decision, consentFailed, clockFailed};
}

/** Rechecks pane lifetime and activity after a consent decision. */
function finishDecision(
  decision: PromptDecision,
  ports: ClipboardActivityPort,
  signal: AbortSignal
): ClipboardResult<boolean> {
  if (signal.aborted) return {ok: false, reason: 'pane-disposed'};
  const activity = paneActivity(ports);
  if (!activity.ok) return activity;
  if (decision.consentFailed) return {ok: false, reason: 'port-failure'};
  if (decision.decision === 'prompt-expired' || decision.decision === 'prompt-failed') {
    return {ok: false, reason: decision.decision};
  }
  return {ok: true, value: decision.decision};
}

async function runPromptLimiter(
  state: CooldownState,
  ports: PromptLimiterPorts,
  signal: AbortSignal
): Promise<ClipboardResult<boolean>> {
  const eligibility = canBeginPrompt(state, ports, signal);
  if (!eligibility.ok) return eligibility;

  const decision = await presentPrompt(state, ports, signal);
  if (decision.clockFailed) return {ok: false, reason: 'port-failure'};
  return finishDecision(decision, ports, signal);
}

/**
 * Creates the single window-wide consent budget shared by its terminal panes.
 *
 * @example
 * ```ts
 * const limiter = createWindowClipboardConsentLimiter();
 * const result = await limiter(ports, paneSignal);
 * if (!result.ok) console.info(result.reason);
 * ```
 */
export function createWindowClipboardConsentLimiter(): ClipboardConsentLimiter {
  const state: CooldownState = {nextAllowedAt: Number.NEGATIVE_INFINITY, isPending: false};
  return (ports, signal) => runPromptLimiter(state, ports, signal);
}

/** A shared consent decision returning its exact policy reason. */
export type ClipboardConsentLimiter = (
  ports: PromptLimiterPorts,
  signal: AbortSignal
) => Promise<ClipboardResult<boolean>>;
