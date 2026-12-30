/**
 * @file Expose the mounted replay probe across the visible and recovery flows.
 * This stable entry point groups installation, observation and fault controls
 * while `probe-lifecycle.ts`, `probe-queries.ts` and `probe-commands.ts` own
 * their separate browser operations.
 */
export {installProbe, publishProbeInPage, type ProbeClock, type ProbeUninstall} from './probe-lifecycle';
export {snapshot, parsedThrough, deliveredBytes, countWrites, readFontOptions} from './probe-queries';
export {resetProbe, corruptCell} from './probe-commands';
