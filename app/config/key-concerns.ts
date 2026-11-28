/**
 * @file The one predicate for "does this diagnostic concern that key?".
 *
 * The settings precheck and the writer's per-edit diagnostics both ask the
 * same question of a diagnostic path, so they share this comparison rather
 * than each keeping its own prefix test.
 */

/**
 * Reports whether a diagnostic at `diagnosticPath` concerns `keyPath` or one
 * of its descendants.
 *
 * @param diagnosticPath - The JSON-pointer path a diagnostic names.
 * @param keyPath - The pointer path of the key being edited.
 * @returns True when the diagnostic sits at or below the key.
 *
 * @example
 * ```ts
 * concernsKeyPath('/config/shell/args', '/config/shell'); // true
 * concernsKeyPath('/config/fontSize', '/config/shell'); // false
 * ```
 */
export const concernsKeyPath = (diagnosticPath: string, keyPath: string): boolean =>
  diagnosticPath === keyPath || diagnosticPath.startsWith(`${keyPath}/`);
