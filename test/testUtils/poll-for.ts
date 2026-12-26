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

/**
 * Polls for an element matching `selector` within `container`.
 *
 * Resolves when a matching element is found within the container, or rejects
 * after `options.timeoutMs` or when `options.signal` aborts. Timers and the
 * observer are released on every outcome.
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
const getContainerDocument = (container: Node & ParentNode): Document | null => {
  return isDocumentNode(container) ? container : container.ownerDocument;
};

export type PollForElementOptions = {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
};

export const pollForElement = <T extends Element = Element>(
  container: Node & ParentNode,
  selector: string,
  options: PollForElementOptions | number = {}
): Promise<T> =>
  new Promise((resolve, reject) => {
    // A pending regression-coverage branch still passes a numeric timeout.
    const normalizedOptions = isNumber(options) ? {timeoutMs: options} : options;
    const {signal, timeoutMs = 2000} = normalizedOptions;
    const abortError = () => new DOMException(`pollForElement: "${selector}" aborted`, 'AbortError');
    if (signal?.aborted) {
      reject(abortError());
      return;
    }

    const getElement = () => container.querySelector<T>(selector);
    const existing = getElement();
    if (existing) {
      resolve(existing);
      return;
    }

    const containerDocument = getContainerDocument(container);
    const observerCandidates: unknown[] = [
      containerDocument?.defaultView?.MutationObserver,
      globalThis.MutationObserver
    ];
    const MutationObserverCtor = observerCandidates.find((candidate) => isMutationObserverConstructor(candidate));
    let observer: MutationObserver | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let isSettled = false;

    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (pollTimer !== null) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      observer?.disconnect();
      signal?.removeEventListener('abort', rejectOnAbort);
    };

    const settle = (complete: () => void) => {
      if (isSettled) return;
      isSettled = true;
      cleanup();
      complete();
    };

    const rejectOnAbort = () => {
      settle(() => reject(abortError()));
    };

    const resolveIfPresent = () => {
      if (isSettled) return false;
      const el = getElement();
      if (el) {
        settle(() => resolve(el));
        return true;
      }

      return false;
    };

    const schedulePoll = () => {
      if (isSettled) return;
      pollTimer = setTimeout(() => {
        pollTimer = null;
        if (!resolveIfPresent()) {
          schedulePoll();
        }
      }, 16);
    };

    signal?.addEventListener('abort', rejectOnAbort, {once: true});
    if (signal?.aborted) {
      rejectOnAbort();
      return;
    }
    timer = setTimeout(() => {
      settle(() => reject(new Error(`pollForElement: "${selector}" not found within ${timeoutMs} ms`)));
    }, timeoutMs);

    try {
      observer = MutationObserverCtor ? new MutationObserverCtor(resolveIfPresent) : null;
      observer?.observe(container, {childList: true, subtree: true, attributes: true});
      schedulePoll();
      resolveIfPresent();
    } catch (error) {
      settle(() => reject(error));
    }
  });
