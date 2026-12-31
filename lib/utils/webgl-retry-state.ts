/** @file Track recovery intent while Term owns the cooldown clock and browser resources. */

/** Example: a recovered pane waits when the pool is full and attaches when it opens. */
export function decideWebGLRetry({
  pending,
  poolSize,
  poolMax
}: Readonly<{
  pending: boolean;
  poolSize: number;
  poolMax: number;
}>): 'wait' | 'attach' {
  if (pending && poolSize >= poolMax) return 'wait';
  return 'attach';
}

/** Recovery intent survives failure-count decay until a slot is available. */
export class WebGLRetryState {
  #pending = false;
  #deferredCount = 0;

  get pending() {
    return this.#pending;
  }

  get deferredCount() {
    return this.#deferredCount;
  }

  onFailure() {
    this.#pending = true;
  }

  onIneligible(hasCooldown: boolean) {
    this.#pending = hasCooldown;
  }

  onWait(isNewWait: boolean) {
    this.#pending = true;
    if (isNewWait) this.#deferredCount += 1;
  }

  onAttach() {
    this.#pending = false;
  }
}
