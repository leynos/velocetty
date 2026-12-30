/** @file Share a pending first-evidence write while allowing retry after I/O failure. */

/** Example: retainFirst(write) saves one successful diagnostic bundle per run. */
export function retainFirst<T>(write: (input: T) => Promise<void>): (input: T) => Promise<void> {
  let hasRecorded = false;
  let pendingWrite: Promise<void> | undefined;
  return async (input) => {
    if (hasRecorded) return;
    if (pendingWrite) return pendingWrite;
    pendingWrite = write(input);
    try {
      await pendingWrite;
      hasRecorded = true;
    } finally {
      pendingWrite = undefined;
    }
  };
}
