/** @file Models the ordered visibility barrier for restored terminal output. */
import {isOutputByteOffset} from '@shared/offset-admission';
export const RESTORE_TIMEOUT_MS = 2000;

export type RestoreRequest = {kind: 'request'; token: number};
export type VisibilityChange = 'unchanged' | 'hidden' | RestoreRequest;
export type RestoreSnapshot = {token: number; target: number | undefined; startedAt: number};

type RestoreProgress = {token: number; completed: number};
type RestoreTarget = {target: number | undefined};
type RestoreTimedProgress = RestoreProgress & RestoreTarget & {latencyMs: number};
type RestoreBarrierUpdate = {visible: boolean; now: number};
type RestoreExpiry = RestoreProgress & {now: number};

export type RestoreReportEvent =
  | (RestoreProgress & {kind: 'requested'; received: number})
  | (RestoreTimedProgress & {kind: 'barrier'})
  | (RestoreTimedProgress & {kind: 'revealed'})
  | (RestoreTimedProgress & {kind: 'timeout'})
  | (RestoreTimedProgress & {kind: 'closed'});

export type RestoreDecision =
  | {reason: 'rendered'; report: Extract<RestoreReportEvent, {kind: 'revealed'}>}
  | {reason: 'timeout'; report: Extract<RestoreReportEvent, {kind: 'timeout'}>};

/** Restore visibility policy independent of browser and xterm objects.
 * Example: shouldRestoreOutput({documentHidden: false, isActiveRootGroup: true}).
 */
export function shouldRestoreOutput(input: {
  documentHidden: boolean;
  isActiveRootGroup: boolean;
  isSettingsSurfaceActive?: boolean;
}): boolean {
  if (input.isSettingsSurfaceActive) return false;
  return !input.documentHidden && input.isActiveRootGroup;
}

/** Tracks a single hide/restore generation and its producer watermark. */
export class OutputRestoreBarrier {
  private visible = true;
  private waiting = false;
  private generation: RestoreSnapshot = {token: 0, target: undefined, startedAt: 0};

  updateVisibility({visible, now}: RestoreBarrierUpdate): VisibilityChange {
    if (this.visible === visible) return 'unchanged';
    this.visible = visible;
    this.waiting = visible;
    if (!visible) {
      this.generation = {...this.generation, target: undefined};
      return 'hidden';
    }
    this.generation = {token: this.generation.token + 1, target: undefined, startedAt: now};
    return {kind: 'request', token: this.generation.token};
  }

  acceptBarrier({token, target}: Pick<RestoreSnapshot, 'token' | 'target'>): boolean {
    if (target !== undefined && !isOutputByteOffset(target)) return false;
    if (!this.canAcceptBarrier(token)) return false;
    this.generation = {...this.generation, target};
    return true;
  }

  private canAcceptBarrier(token: number): boolean {
    if (!this.waiting) return false;
    if (token !== this.generation.token) return false;
    return this.generation.target === undefined;
  }

  canReveal(completed: number): boolean {
    return this.waiting && this.generation.target !== undefined && completed >= this.generation.target;
  }

  reveal({completed, now}: Pick<RestoreProgress, 'completed'> & {now: number}): RestoreDecision | undefined {
    if (!this.canReveal(completed)) return undefined;
    return this.complete('rendered', {completed, now});
  }

  expire({token, completed, now}: RestoreExpiry): RestoreDecision | undefined {
    if (!this.waiting || token !== this.generation.token) return undefined;
    return this.complete('timeout', {completed, now});
  }

  finish(): RestoreSnapshot | undefined {
    if (!this.waiting) return undefined;
    this.waiting = false;
    return this.snapshot();
  }

  snapshot(): RestoreSnapshot {
    return {...this.generation};
  }

  get isWaiting(): boolean {
    return this.waiting;
  }

  get isVisible(): boolean {
    return this.visible;
  }

  private complete(
    reason: RestoreDecision['reason'],
    progress: {completed: number; now: number}
  ): RestoreDecision | undefined {
    const snapshot = this.finish();
    if (!snapshot) return undefined;
    const fields = {
      token: snapshot.token,
      target: snapshot.target,
      completed: progress.completed,
      latencyMs: Math.max(0, progress.now - snapshot.startedAt)
    };
    if (reason === 'rendered') return {reason, report: {kind: 'revealed', ...fields}};
    return {reason, report: {kind: 'timeout', ...fields}};
  }
}
