/** @file Select a shell-free launch command for resolved application paths. */

/**
 * Use Launch Services for ordinary macOS launches and retain direct execution
 * for verbose mode so the CLI can stream the child's output.
 *
 * @example
 * macOpenArguments('darwin', false, ['/a b']) // ['-b', 'co.zeit.hyper', '/a b']
 * macOpenArguments('darwin', true, []) // undefined
 */
export const macOpenArguments = (platform: NodeJS.Platform, isVerbose: boolean, paths: readonly string[]) =>
  platform === 'darwin' && !isVerbose ? ['-b', 'co.zeit.hyper', ...paths] : undefined;
