/** @file Coordinates restore decisions with an injected surface, scheduler and reporter. */
import type {OutputSurface} from './output-surface';
import type {OutputRestoreBarrier, RestoreDecision, RestoreReportEvent} from './output-restore-barrier';

export type OutputReport = (event: RestoreReportEvent) => void;
export type OutputClock = () => number;
export type RestoreScheduler = (callback: () => void) => () => void;

type RestoreExpirySchedule = {
  schedule: RestoreScheduler;
  token: number;
  expire: (token: number) => void;
};
type RestoreExpiry = {token: number};
type RestoreClose = {now: number};

function scheduleRestoreExpiry({schedule, token, expire}: RestoreExpirySchedule): () => void {
  return schedule(() => expire(token));
}

/** Coordinates paint suppression with parser progress and restore fences.
 * Example: updateVisibility(false, 0, 0, request), then updateVisibility(true, 12, 0, request).
 */
export class OutputPresentation {
  private surface: OutputSurface | undefined;
  private render: {dispose(): void} | undefined;
  private cancelTimeout: (() => void) | undefined;
  private completed = 0;

  constructor(
    private readonly barrier: OutputRestoreBarrier,
    private readonly schedule: RestoreScheduler,
    private readonly now: OutputClock,
    /** TerminalOutput owns external reporting and forwards these transitions. */
    private readonly onRestoreEvent?: OutputReport
  ) {}

  attach(surface: OutputSurface): void {
    this.surface = surface;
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
    const surface = this.surface;
    if (!surface || this.render) return;
    this.render = surface.onRender(() => this.reveal());
    surface.refresh();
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
    if (decision.reason === 'timeout') this.surface?.refresh();
    this.paintSuppression();
    this.onRestoreEvent?.(decision.report);
  }

  private paintSuppression(): void {
    this.surface?.setVisible(this.barrier.isVisible && !this.barrier.isWaiting);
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
    this.surface = undefined;
  }

  close(): void {
    this.clearPendingPresentation();
    this.surface = undefined;
  }
}
