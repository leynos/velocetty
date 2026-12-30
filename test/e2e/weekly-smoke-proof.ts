/** @file Observe the proof a shell creates through output redirection. */

/**
 * Example: waitForCondition(shellProof(path), timeout, message).
 * A handle opened before redirection finishes can cache the empty file size.
 * Reopen on every poll so the test sees the actual completed shell output.
 */
export function shellProof(file: string) {
  return async () => {
    const proof = Bun.file(file);
    if (!(await proof.exists())) return false;
    const text = await proof.text();
    return text.trim() === 'ready';
  };
}
