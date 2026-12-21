/** @file Owns the DOM and xterm rendering adapter for output restoration. */
import type {OutputTerminal} from './terminal-output';
import {OutputRestoreBarrier, type RestoreDecision, type RestoreReportEvent} from './output-restore-barrier';

export type OutputReport = (event: RestoreReportEvent) => void;
export type OutputClock = () => number;
export type RestoreScheduler = (callback: () => void) => () => void;

type OutputOpacityUpdate = {element: HTMLElement | undefined; shouldShow: boolean};
type RestoreExpirySchedule = {
  schedule: RestoreScheduler;
  token: number;
  expire: (token: number) => void;
};
type RestoreExpiry = {token: number};
type RestoreClose = {now: number};

function setOutputOpacity({element, shouldShow}: OutputOpacityUpdate): void {
  if (element) element.style.opacity = shouldShow ? '' : '0';
}

function scheduleRestoreExpiry({schedule, token, expire}: RestoreExpirySchedule): () => void {
  return schedule(() => expire(token));
}

function listenForFreshRender(terminal: OutputTerminal, reveal: () => void): {dispose(): void} {
  return terminal.onRender(reveal);
}

function refreshTerminal(terminal: OutputTerminal): void {
  terminal.refresh(0, terminal.rows - 1);
}

/** Coordinates paint suppression with parser progress and restore fences.
 * Example: updateVisibility(false, 0, 0, request), then updateVisibility(true, 12, 0, request).
 */
export class OutputPresentation {
  private terminal: OutputTerminal | undefined;
  private element: HTMLElement | undefined;
  private render: {dispose(): void} | undefined;
  private cancelTimeout: (() => void) | undefined;
  private completed = 0;

  constructor(
    private readonly barrier = new OutputRestoreBarrier(),
    private readonly schedule: RestoreScheduler,
    private readonly now: OutputClock,
    /** TerminalOutput owns external reporting and forwards these transitions. */
    private readonly onRestoreEvent?: OutputReport
  ) {}

  attach(terminal: OutputTerminal, element: HTMLElement): void {
    this.terminal = terminal;
    this.element = element;
    this.paintSuppression();
  }

  updateVisibility(visible: boolean, received: number, completed: number, request: (token: number) => void): void {
    this.completed = completed;
    const now = this.now();
    if (!visible && this.barrier.isWaiting) this.closeWaitingRestore({now});
    const change = this.barrier.updateVisibility({visible, now});
    if (change === 'unchanged') return;
    this.clearPendingPresentation();
    this.paintSuppression();
    if (change === 'hidden') return;
    this.onRestoreEvent?.({kind: 'requested', token: change.token, received, completed});
    this.cancelTimeout = scheduleRestoreExpiry({
      schedule: this.schedule,
      token: change.token,
      expire: (token) => this.expire({token})
    });
    request(change.token);
  }

  acceptBarrier(token: number, target: number, completed: number): void {
    this.completed = completed;
    if (!this.barrier.acceptBarrier({token, target})) return;
    const snapshot = this.barrier.snapshot();
    this.onRestoreEvent?.({
      kind: 'barrier',
      token,
      target,
      completed,
      latencyMs: Math.max(0, this.now() - snapshot.startedAt)
    });
    this.armFreshRender(completed);
  }

  /** Queries whether a fresh render could reveal the current generation.
   * Example: canReveal(12) returns whether 12 parsed bytes meet the fence.
   */
  canReveal(completed: number): boolean {
    return this.barrier.canReveal(completed);
  }

  /** Arms xterm rendering when parser progress has crossed the accepted fence.
   * Example: armFreshRender(12) schedules a fresh render after the 12-byte fence.
   */
  armFreshRender(completed: number): void {
    this.completed = completed;
    if (!this.canReveal(completed)) return;
    const terminal = this.terminal;
    if (terminal === undefined || this.render !== undefined) return;
    this.render = listenForFreshRender(terminal, () => this.reveal());
    refreshTerminal(terminal);
  }

  private expire({token}: RestoreExpiry): void {
    const decision = this.barrier.expire({token, completed: this.completed, now: this.now()});
    if (decision) this.applyDecision(decision);
  }

  private reveal(): void {
    const decision = this.barrier.reveal({completed: this.completed, now: this.now()});
    if (decision) this.applyDecision(decision);
  }

  private applyDecision(decision: RestoreDecision): void {
    this.clearPendingPresentation();
    if (decision.reason === 'timeout' && this.terminal) refreshTerminal(this.terminal);
    this.paintSuppression();
    this.onRestoreEvent?.(decision.report);
  }

  private paintSuppression(): void {
    setOutputOpacity({element: this.element, shouldShow: this.barrier.isVisible && !this.barrier.isWaiting});
  }

  private closeWaitingRestore({now}: RestoreClose): void {
    const snapshot = this.barrier.finish();
    if (!snapshot) return;
    this.onRestoreEvent?.({
      kind: 'closed',
      token: snapshot.token,
      target: snapshot.target,
      completed: this.completed,
      latencyMs: Math.max(0, now - snapshot.startedAt)
    });
  }

  private clearPendingPresentation(): void {
    this.cancelTimeout?.();
    this.cancelTimeout = undefined;
    this.render?.dispose();
    this.render = undefined;
  }

  detach(): void {
    this.render?.dispose();
    this.render = undefined;
    this.terminal = undefined;
    this.element = undefined;
  }

  close(): void {
    this.clearPendingPresentation();
    this.terminal = undefined;
    this.element = undefined;
  }
}
