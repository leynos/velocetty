/** @file Bridge xterm OSC progress events to bounded per-session renderer updates. */
import {ProgressAddon} from '@xterm/addon-progress';
import type {IProgressState} from '@xterm/addon-progress';
import type {IDisposable, Terminal} from '@xterm/xterm';
import {normalizeProgress} from './progress-state';
import type {ProgressReport} from './progress-state';

type Publish = (report: ProgressReport | null) => void;
type Timer = ReturnType<typeof globalThis.setTimeout>;

/** Batches rapid OSC updates while retaining the latest explicit clear. */
export class ProgressDelivery {
  private pending: ProgressReport | null | undefined;
  private timer: Timer | null = null;
  private publish: Publish;

  constructor(publish: Publish) {
    this.publish = publish;
  }

  setPublisher(publish: Publish) {
    this.publish = publish;
  }

  accept(state: IProgressState) {
    const update = normalizeProgress(state);
    if (update.kind === 'ignore') return;
    this.pending = update.kind === 'clear' ? null : update.report;
    if (this.timer !== null) return;
    this.timer = globalThis.setTimeout(() => this.flush(), 50);
  }

  flush() {
    if (this.timer !== null) globalThis.clearTimeout(this.timer);
    this.timer = null;
    if (this.pending === undefined) return;
    const report = this.pending;
    this.pending = undefined;
    this.publish(report);
  }

  dispose() {
    if (this.timer !== null) globalThis.clearTimeout(this.timer);
    this.timer = null;
    this.pending = undefined;
  }
}

type Registration = {addon: ProgressAddon; listener: IDisposable; delivery: ProgressDelivery};
const registrations = new WeakMap<Terminal, Registration>();

/** Example: attachProgress(term, publish) keeps reporting through a tab remount. */
export function attachProgress(term: Terminal, publish: Publish): void {
  const existing = registrations.get(term);
  if (existing) {
    existing.delivery.setPublisher(publish);
    return;
  }
  const addon = new ProgressAddon();
  const delivery = new ProgressDelivery(publish);
  term.loadAddon(addon);
  const listener = addon.onChange((state) => delivery.accept(state));
  registrations.set(term, {addon, listener, delivery});
}

/** Example: disposeProgress(term) cancels pending UI updates before disposal. */
export function disposeProgress(term: Terminal): void {
  const registration = registrations.get(term);
  if (!registration) return;
  registration.delivery.dispose();
  registration.listener.dispose();
  registration.addon.dispose();
  registrations.delete(term);
}
