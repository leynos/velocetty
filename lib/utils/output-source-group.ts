/** @file Tracks ordered plugin invocations until their terminal writes have all parsed. */
import {
  scheduleOutputAcknowledgement,
  type OutputAcknowledgement,
  type OutputAcknowledgementScheduler
} from './output-parser-progress';

type SourceOwner = {readonly token: symbol};
type SourceCompletion = {bytes: number; acknowledge: OutputAcknowledgement};

/** One source batch, independent of how plugins split or decorate its output.
 * Example: group.addWrite(ack)?.(); group.settle() makes parsed writes eligible.
 */
export class OutputSourceGroup {
  private pending = 0;
  private hasWrites = false;
  private settled = false;
  private failed = false;
  private committed = false;
  private closed = false;
  private acknowledge: OutputAcknowledgement | undefined;
  constructor(
    private readonly owner: SourceOwner,
    readonly bytes: number,
    private changed: (() => void) | undefined
  ) {}
  belongsTo(owner: SourceOwner): boolean {
    return !this.closed && this.owner === owner;
  }
  addWrite(acknowledge: OutputAcknowledgement): (() => void) | undefined {
    if (!this.acceptsWrites) return;
    this.pending++;
    this.hasWrites = true;
    this.acknowledge = acknowledge;
    let parsed = false;
    return () => {
      if (parsed) return;
      if (this.closed) return;
      parsed = true;
      this.pending--;
      if (this.ready) this.changed?.();
    };
  }
  settle(): void {
    this.settled = true;
    if (this.ready) this.changed?.();
  }
  /** End a failed invocation without replaying or bypassing plugin filtering.
   * Example: group.fail(ack) releases an empty group or waits for its parser callbacks.
   */
  fail(acknowledge: OutputAcknowledgement): void {
    if (!this.acceptsWrites) return;
    this.failed = true;
    this.acknowledge ??= acknowledge;
    this.settle();
  }
  private get acceptsWrites(): boolean {
    if (this.closed) return false;
    if (this.committed) return false;
    return !this.failed;
  }
  get ready(): boolean {
    if (!this.settled) return false;
    if (this.closed || this.committed) return false;
    if (!this.hasWrites && !this.failed) return false;
    return this.pending === 0;
  }
  commit(): SourceCompletion | undefined {
    this.committed = true;
    this.changed = undefined;
    const acknowledge = this.acknowledge;
    this.acknowledge = undefined;
    return acknowledge ? {bytes: this.bytes, acknowledge} : undefined;
  }
  close(): void {
    this.closed = true;
    this.changed = undefined;
    this.acknowledge = undefined;
  }
}

/** Advances cumulative progress only through contiguous, completed source invocations.
 * Example: queue.begin(offset) creates a group before invoking a plugin.
 */
export class OutputSourceQueue {
  private readonly owner: SourceOwner = {token: Symbol('source-output-owner')};
  private groups: OutputSourceGroup[] = [];
  private head = 0;
  private lastOffset = 0;
  private scheduled = false;
  private closed = false;
  constructor(
    private readonly complete: (completion: SourceCompletion) => void,
    private readonly schedule: OutputAcknowledgementScheduler = scheduleOutputAcknowledgement
  ) {}
  begin(bytes: number): OutputSourceGroup | undefined {
    if (this.closed) return;
    if (bytes <= this.lastOffset) return;
    this.lastOffset = bytes;
    const group = new OutputSourceGroup(this.owner, bytes, () => this.requestDrain());
    this.groups.push(group);
    return group;
  }
  owns(group: OutputSourceGroup): boolean {
    return !this.closed && group.belongsTo(this.owner);
  }
  private requestDrain(): void {
    if (this.closed) return;
    if (this.scheduled) return;
    this.scheduled = true;
    this.schedule(() => this.drain());
  }
  private drain(): void {
    this.scheduled = false;
    if (this.closed) return;
    let completion: SourceCompletion | undefined;
    while (this.groups[this.head]?.ready) {
      const group = this.groups.at(this.head);
      if (!group) break;
      this.head += 1;
      completion = group.commit();
    }
    if (this.shouldCompact) {
      this.groups = this.groups.slice(this.head);
      this.head = 0;
    }
    if (completion) this.complete(completion);
  }
  private get shouldCompact(): boolean {
    if (this.head >= 1024) return true;
    return this.head === this.groups.length;
  }
  close(): void {
    this.closed = true;
    for (const group of this.groups) group.close();
    this.groups = [];
  }
}
