/**
 * @file Polling helper for DOM elements using MutationObserver.
 *
 * `pollForElement(container, selector, options)` waits for a matching element.
 * MutationObserver reacts to DOM changes, with a 16 ms polling backstop.
 */

import {isFunction, isNumber, isObject} from '@shared/types/guards';

type MutationObserverConstructor = typeof MutationObserver;

const isMutationObserverConstructor = (candidate: unknown): candidate is MutationObserverConstructor => {
  if (typeof candidate !== 'function') {
    return false;
  }

  const prototype: unknown = candidate.prototype;
  if (!isObject(prototype)) {
    return false;
  }

  const observeMethod = Object.getOwnPropertyDescriptor(prototype, 'observe')?.value;
  const disconnectMethod = Object.getOwnPropertyDescriptor(prototype, 'disconnect')?.value;
  return isFunction(observeMethod) && isFunction(disconnectMethod);
};

const isDocumentNode = (node: Node): node is Document => 'defaultView' in node;

const getContainerDocument = (container: Node & ParentNode): Document | null => {
  return isDocumentNode(container) ? container : container.ownerDocument;
};

export type PollForElementOptions = {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
};

// DOMException constructor options differ between runtimes. Match Error.cause
// without depending on a third argument or making the reason enumerable.
const abortError = (selector: string, signal: AbortSignal | undefined): DOMException => {
  const error = new DOMException(`pollForElement: "${selector}" aborted`, 'AbortError');
  if (signal && 'reason' in signal) {
    Object.defineProperty(error, 'cause', {value: signal.reason, writable: true, configurable: true});
  }
  return error;
};

/** Selects the observer supplied by the container's DOM, if available. */
const mutationObserverFor = (container: Node & ParentNode): MutationObserverConstructor | undefined => {
  const containerDocument = getContainerDocument(container);
  const candidates: unknown[] = [containerDocument?.defaultView?.MutationObserver, globalThis.MutationObserver];
  return candidates.find((candidate) => isMutationObserverConstructor(candidate));
};

/** Owns every resource acquired during one pending DOM lookup. */
type ElementWaitRequest<T extends Element> = Readonly<{
  container: Node & ParentNode;
  selector: string;
  timeoutMs: number;
  signal: AbortSignal | undefined;
  Observer: MutationObserverConstructor | undefined;
  resolve: (element: T) => void;
  reject: (reason: unknown) => void;
}>;

class ElementWait<T extends Element> {
  private observer: MutationObserver | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private isSettled = false;

  constructor(private readonly request: ElementWaitRequest<T>) {}

  private cleanup = (): void => {
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.pollTimer !== null) clearTimeout(this.pollTimer);
    this.observer?.disconnect();
    this.request.signal?.removeEventListener('abort', this.rejectOnAbort);
    this.timer = null;
    this.pollTimer = null;
  };

  private settle = (complete: () => void): void => {
    if (this.isSettled) return;
    this.isSettled = true;
    this.cleanup();
    complete();
  };

  private rejectOnAbort = (): void => {
    this.settle(() => this.request.reject(abortError(this.request.selector, this.request.signal)));
  };

  private resolveIfPresent = (): boolean => {
    if (this.isSettled) return false;
    const element = this.request.container.querySelector<T>(this.request.selector);
    if (!element) return false;
    this.settle(() => this.request.resolve(element));
    return true;
  };

  private schedulePoll = (): void => {
    if (this.isSettled) return;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      if (!this.resolveIfPresent()) this.schedulePoll();
    }, 16);
  };

  start(): void {
    this.request.signal?.addEventListener('abort', this.rejectOnAbort, {once: true});
    if (this.request.signal?.aborted) {
      this.rejectOnAbort();
      return;
    }
    this.timer = setTimeout(() => {
      this.settle(() =>
        this.request.reject(
          new Error(`pollForElement: "${this.request.selector}" not found within ${this.request.timeoutMs} ms`)
        )
      );
    }, this.request.timeoutMs);
    try {
      this.observer = this.request.Observer ? new this.request.Observer(this.resolveIfPresent) : null;
      this.observer?.observe(this.request.container, {childList: true, subtree: true, attributes: true});
      this.schedulePoll();
      this.resolveIfPresent();
    } catch (error) {
      this.settle(() => this.request.reject(error));
    }
  }
}

/**
 * Polls for an element matching `selector` within `container`.
 *
 * Resolves when a matching element is found within the container, or rejects
 * after `options.timeoutMs` or when `options.signal` aborts. Timers and the
 * observer are released on every outcome. A pre-aborted signal rejects
 * before querying the container, even if the element already exists.
 *
 * @param container - The parent node to search within.
 * @param selector - The CSS selector to match.
 * @param options - Maximum wait and optional cancellation signal.
 * @returns Promise that resolves with the found element.
 * @throws Error if the element is not found within the timeout.
 * @throws DOMException named AbortError if the signal is aborted.
 *
 * @example
 * ```ts
 * const {container, teardown} = await renderSearchBox(overrides);
 * const output = await pollForElement<HTMLOutputElement>(container, 'output',
 *   {timeoutMs: 250, signal: controller.signal});
 * expect(output.textContent?.trim()).toBe('expected');
 * ```
 */
export const pollForElement = <T extends Element = Element>(
  container: Node & ParentNode,
  selector: string,
  options: PollForElementOptions | number = {}
): Promise<T> =>
  new Promise((resolve, reject) => {
    // A pending regression-coverage branch still passes a numeric timeout.
    const normalizedOptions = isNumber(options) ? {timeoutMs: options} : options;
    const {signal, timeoutMs = 2000} = normalizedOptions;
    if (signal?.aborted) {
      reject(abortError(selector, signal));
      return;
    }
    const existing = container.querySelector<T>(selector);
    if (existing) {
      resolve(existing);
      return;
    }
    new ElementWait<T>({
      container,
      selector,
      timeoutMs,
      signal,
      Observer: mutationObserverFor(container),
      resolve,
      reject
    }).start();
  });
