/**
 * @file Bridge xterm reports to bounded per-session updates.
 * lib/components/term.tsx mounts this adapter around xterm's loadAddon port.
 * The progress handle keeps the subscription alive across pane remounts.
 */
import {ProgressAddon} from '@xterm/addon-progress';
import type {IProgressState} from '@xterm/addon-progress';
import type {ITerminalAddon, IDisposable, Terminal} from '@xterm/xterm';
import {normalizeProgress} from './progress-state';
import type {ProgressReport} from './progress-state';

type Publish = (report: ProgressReport | null) => void;
type Timer = ReturnType<typeof globalThis.setTimeout> | number;
export type ProgressTerminal = Pick<Terminal, 'loadAddon'>;
export type ProgressScheduler = Readonly<{
  schedule(callback: () => void, delayMs: number): Timer;
  cancel(timer: Timer): void;
}>;
const browserScheduler: ProgressScheduler = {
  schedule: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  cancel: (timer) => globalThis.clearTimeout(timer)
};
export type ProgressAddonPort = ITerminalAddon & Pick<ProgressAddon, 'onChange'>;
export type ProgressDependencies = Readonly<{
  createAddon(): ProgressAddonPort;
  scheduler: ProgressScheduler;
}>;
/** Reject a missing state before the add-on converts empty strings to zero. */
class CheckedProgressAddon extends ProgressAddon {
  private validation?: IDisposable;

  override activate(terminal: Terminal) {
    super.activate(terminal);
    // xterm consults handlers in reverse order. Let the add-on parse valid
    // reports and leave other OSC 9 protocols to their registered handlers.
    this.validation = terminal.parser.registerOscHandler(9, (data) => data === '4;' || data.startsWith('4;;'));
  }

  override dispose() {
    this.validation?.dispose();
    super.dispose();
  }
}

const browserDependencies: ProgressDependencies = {
  createAddon: () => new CheckedProgressAddon(),
  scheduler: browserScheduler
};

/** Batches rapid OSC updates while retaining the latest explicit clear. */
export class ProgressDelivery {
  private pending: ProgressReport | null | undefined;
  private timer: Timer | null = null;
  private publish: Publish;
  private readonly scheduler: ProgressScheduler;

  constructor(publish: Publish, scheduler: ProgressScheduler = browserScheduler) {
    this.publish = publish;
    this.scheduler = scheduler;
  }

  setPublisher(publish: Publish) {
    this.publish = publish;
  }

  accept(state: IProgressState) {
    const update = normalizeProgress(state);
    if (update.kind === 'ignore') return;
    this.pending = update.kind === 'clear' ? null : update.report;
    if (this.timer !== null) return;
    this.timer = this.scheduler.schedule(() => this.flush(), 50);
  }

  flush() {
    if (this.timer !== null) this.scheduler.cancel(this.timer);
    this.timer = null;
    if (this.pending === undefined) return;
    const report = this.pending;
    this.pending = undefined;
    this.publish(report);
  }

  dispose() {
    if (this.timer !== null) this.scheduler.cancel(this.timer);
    this.timer = null;
    this.pending = undefined;
  }
}

export type ProgressHandle = Readonly<{
  term: ProgressTerminal;
  addon: ProgressAddonPort;
  listener: IDisposable;
  delivery: ProgressDelivery;
  setPublisher(publish: Publish): void;
  dispose(): void;
}>;

/** Example: attachProgress(term, publish, deps, prior) transfers a remounted pane. */
export function attachProgress(
  term: ProgressTerminal,
  publish: Publish,
  deps: ProgressDependencies = browserDependencies,
  prior?: ProgressHandle
): ProgressHandle {
  if (prior) {
    if (prior.term !== term) throw new Error('Progress handle belongs to another terminal');
    prior.setPublisher(publish);
    return prior;
  }
  const addon = deps.createAddon();
  const delivery = new ProgressDelivery(publish, deps.scheduler);
  term.loadAddon(addon);
  let isDisposed = false;
  const listener = addon.onChange((state) => {
    if (!isDisposed) delivery.accept(state);
  });
  return {
    term,
    addon,
    listener,
    delivery,
    setPublisher: (next) => delivery.setPublisher(next),
    dispose() {
      if (isDisposed) return;
      isDisposed = true;
      delivery.dispose();
      listener.dispose();
      addon.dispose();
    }
  };
}
