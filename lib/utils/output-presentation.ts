/** @file Owns the DOM and xterm rendering adapter for output restoration. */
import type {OutputTerminal} from './terminal-output';
import {OutputRestoreBarrier, type RestoreDecision, type RestoreReportEvent} from './output-restore-barrier';

export type OutputReport = (event: RestoreReportEvent) => void;
export type OutputClock = () => number;
export type RestoreScheduler = (callback: () => void) => () => void;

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
    private readonly report?: OutputReport
  ) {}

  attach(terminal: OutputTerminal, element: HTMLElement): void {
    this.terminal = terminal;
    this.element = element;
    this.paintSuppression();
  }

  updateVisibility(visible: boolean, received: number, completed: number, request: (token: number) => void): void {
    this.completed = completed;
    const change = this.barrier.updateVisibility({visible, now: this.now()});
    if (change === 'unchanged') return;
    this.clearPendingPresentation();
    this.paintSuppression();
    if (change === 'hidden') return;
    this.report?.({kind: 'requested', token: change.token, received, completed});
    this.cancelTimeout = this.schedule(() => this.expire(change.token));
    request(change.token);
  }

  acceptBarrier(token: number, target: number, completed: number): void {
    this.completed = completed;
    if (!this.barrier.acceptBarrier({token, target})) return;
    this.report?.({kind: 'barrier', token, target, completed});
    this.checkParserProgress(completed);
  }

  checkParserProgress(completed: number): void {
    this.completed = completed;
    if (!this.barrier.canReveal(completed)) return;
    const terminal = this.terminal;
    if (terminal === undefined || this.render !== undefined) return;
    this.render = terminal.onRender(() => this.reveal());
    terminal.refresh(0, terminal.rows - 1);
  }

  private expire(token: number): void {
    const decision = this.barrier.expire({token, completed: this.completed, now: this.now()});
    if (decision) this.applyDecision(decision);
  }

  private reveal(): void {
    const decision = this.barrier.reveal({completed: this.completed, now: this.now()});
    if (decision) this.applyDecision(decision);
  }

  private applyDecision(decision: RestoreDecision): void {
    this.clearPendingPresentation();
    if (decision.reason === 'timeout') this.terminal?.refresh(0, this.terminal.rows - 1);
    this.paintSuppression();
    this.report?.(decision.report);
  }

  private paintSuppression(): void {
    if (this.element) this.element.style.opacity = this.barrier.isVisible && !this.barrier.isWaiting ? '' : '0';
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
    this.barrier.finish();
    this.clearPendingPresentation();
    this.terminal = undefined;
    this.element = undefined;
  }
}
