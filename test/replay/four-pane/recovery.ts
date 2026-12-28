/** @file Keep shell recovery markers and post-recovery failures explicit. */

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
