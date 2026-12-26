/**
 * @file One ordered queue for the settings service's writes.
 *
 * `writeConfigEdit` retries a busy file with a backoff, so a later write could
 * otherwise reach the file first and an earlier retry then overwrite its value.
 * A write submitted to an idle queue starts immediately, so the writer's
 * synchronous critical section is unchanged in the common case.
 */

/** The queue surface the service uses. */
export type WriteQueue = {
  /** Runs `task` after every task already submitted, preserving order. */
  readonly enqueue: <T>(task: () => Promise<T>) => Promise<T>;
};

/**
 * Creates one ordered queue.
 *
 * @returns The queue; a refused task still releases it for the next task.
 *
 * @example
 * ```ts
 * const queue = createWriteQueue();
 * await queue.enqueue(() => service.setValue(target, 16));
 * ```
 */
export const createWriteQueue = (): WriteQueue => {
  /** The task at the tail of the queue, or `undefined` when it is idle. */
  let pending: Promise<void> | undefined;

  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const started = pending === undefined ? task() : pending.then(task);
    // A refused task releases the queue just as an applied one does: the next
    // submission still runs, and the refusing caller sees its own outcome.
    const settled = (async () => {
      try {
        await started;
      } catch {
        // The outcome is already reported through `started`; the queue only
        // needs to know the task finished.
      }
    })();
    pending = settled;
    // Only the last task releases the queue; while a later one is waiting, it
    // still starts after this one settles.
    void settled.then(() => {
      if (pending === settled) {
        pending = undefined;
      }
    });
    return started;
  };

  return {enqueue};
};
