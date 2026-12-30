/** @file Keep shell recovery markers and post-recovery failures explicit. */

/** Example: a failed transition still gets a shell sentinel before its error propagates. */
export async function recoverOnFailure<T>(measurement: Promise<T>, recover: () => Promise<void>): Promise<T> {
  try {
    return await measurement;
  } catch (error) {
    try {
      await recover();
    } catch (recoveryError) {
      const message = error instanceof Error ? error.message : 'Measurement and shell recovery failed';
      throw new AggregateError([error, recoveryError], message, {cause: error});
    }
    throw error;
  }
}

/** Example: dispose a meter on success or failure, retaining both errors if cleanup also fails. */
export async function measureAndDispose<T>(measure: () => Promise<T>, dispose: () => Promise<void>): Promise<T> {
  const result = await recoverOnFailure(Promise.resolve().then(measure), dispose);
  await dispose();
  return result;
}

type Cleanup = () => Promise<void>;

/**
 * Run every teardown step in order, retaining the original failure first.
 * Example: a failed application close still permits profile cleanup and event writing.
 */
export async function runWithTeardown(run: Cleanup, teardown: readonly Cleanup[]) {
  const errors: unknown[] = [];
  for (const step of [run, ...teardown]) {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, 'Four-pane run or teardown failed', {cause: errors[0]});
  }
}

export type RecoveryActions = Readonly<{
  type: (text: string, options: Readonly<{delay: number}>) => Promise<void>;
  submit: () => Promise<void>;
}>;

export type IncompleteSample = Readonly<{step: number; reason: string}>;

/** Example: pane 2 is marked only after its previous terminal row is cleared. */
export async function submitRecoveryMarker(actions: RecoveryActions, pane: number) {
  await actions.type(`printf '\\r\\033[2KRETURN-%s-OK\\n' ${pane}`, {delay: 20});
  await actions.submit();
}

/** Example: sample 3 is reported only after all shells have had a recovery attempt. */
export async function recoverBeforeReporting(
  incompleteSamples: readonly IncompleteSample[],
  recover: () => Promise<void>
) {
  await recover();
  const first = incompleteSamples.at(0);
  if (first) throw new Error(`Incomplete sample ${first.step}: ${first.reason}`);
}
