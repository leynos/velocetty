/** @file Poll asynchronous observations for replay and Electron checks. */

/** Example: await waitForCondition(isReady, 5000, 'Renderer did not start'). */
export const waitForCondition = async (condition: () => Promise<boolean>, timeout: number, message: string) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(message);
};
