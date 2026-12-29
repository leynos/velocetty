/**
 * @file Wait for an asynchronous browser condition without coupling callers to E2E modules.
 * Replay and end-to-end tests share the same bounded polling behaviour.
 */

/** Example: await waitForCondition(() => page.locator('.ready').count().then(Boolean), 5000, 'Ready timeout'). */
export async function waitForCondition(condition: () => Promise<boolean>, timeout: number, message: string) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(message);
}
