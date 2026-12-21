/** @file Models the ordered visibility barrier for restored terminal output. */
export type RestoreRequest = {kind: 'request'; token: number};
export type VisibilityChange = 'unchanged' | 'hidden' | RestoreRequest;
export type RestoreSnapshot = {token: number; target: number | undefined; startedAt: number};

export type RestoreReportEvent =
  | {kind: 'requested'; token: number; received: number; completed: number}
  | {kind: 'barrier'; token: number; target: number; completed: number}
  | {kind: 'revealed'; token: number; target: number | undefined; completed: number; latencyMs: number}
  | {kind: 'timeout'; token: number; target: number | undefined; completed: number; latencyMs: number}
  | {kind: 'closed'; token: number; target: number | undefined; completed: number};

/** Restore visibility policy independent of browser and xterm objects.
 * Example: shouldRestoreOutput({documentHidden: false, isActiveRootGroup: true}).
 */
export function shouldRestoreOutput(input: {documentHidden: boolean; isActiveRootGroup: boolean}): boolean {
  return !input.documentHidden && input.isActiveRootGroup;
}

/** Tracks a single hide/restore generation and its producer watermark. */
export class OutputRestoreBarrier {
  private visible = true;
  private waiting = false;
  private token = 0;
  private target: number | undefined;
  private startedAt = 0;

  updateVisibility(visible: boolean, now: number): VisibilityChange {
    if (this.visible === visible) return 'unchanged';
    this.visible = visible;
    this.waiting = visible;
    this.target = undefined;
    if (!visible) return 'hidden';
    this.startedAt = now;
    return {kind: 'request', token: ++this.token};
  }

  acceptBarrier(token: number, target: number): boolean {
    if (!this.canAcceptBarrier(token)) return false;
    this.target = target;
    return true;
  }

  private canAcceptBarrier(token: number): boolean {
    if (!this.waiting) return false;
    if (token !== this.token) return false;
    return this.target === undefined;
  }

  canReveal(completed: number): boolean {
    return this.waiting && this.target !== undefined && completed >= this.target;
  }

  finish(): RestoreSnapshot | undefined {
    if (!this.waiting) return undefined;
    this.waiting = false;
    return this.snapshot();
  }

  snapshot(): RestoreSnapshot {
    return {token: this.token, target: this.target, startedAt: this.startedAt};
  }

  get isWaiting(): boolean {
    return this.waiting;
  }

  get isVisible(): boolean {
    return this.visible;
  }
}
