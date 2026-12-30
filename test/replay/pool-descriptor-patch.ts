/**
 * @file Create browser-local descriptor patchers for replay instrumentation.
 * Playwright serializes replay commands, so callers pass this page-side handle
 * instead of relying on imported helpers captured from the Node process.
 */
import type {JSHandle, Page} from 'playwright';

export type DescriptorPatcher = <T extends object, K extends keyof T>(
  target: T,
  property: K,
  replacement: T[K]
) => () => void;

/** Example: createDescriptorPatcher()(target, 'method', replacement) restores the original descriptor. */
export function createDescriptorPatcher(): DescriptorPatcher {
  return function patchDescriptor<T extends object, K extends keyof T>(target: T, property: K, replacement: T[K]) {
    const original = Object.getOwnPropertyDescriptor(target, property);
    Object.defineProperty(target, property, {
      configurable: true,
      enumerable: original?.enumerable ?? true,
      writable: true,
      value: replacement
    });

    let active = true;
    return function restoreDescriptor() {
      if (!active) return;
      active = false;
      if (original) Object.defineProperty(target, property, original);
      else Reflect.deleteProperty(target, property);
    };
  };
}

/** Example: run an installer with a page-owned patcher and release its handle afterward. */
export async function withDescriptorPatcher<T>(page: Page, work: (patch: JSHandle<DescriptorPatcher>) => Promise<T>) {
  const patch = await page.evaluateHandle(createDescriptorPatcher);
  try {
    return await work(patch);
  } finally {
    await patch.dispose();
  }
}
