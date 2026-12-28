/**
 * @file Expose the visible replay operations used by replay-passes.
 * Keep adapter wiring separate from checkpoint measurement and report retention.
 */
export {visiblePorts} from './visible-ports';
export type {VisiblePorts} from './visible-ports';
export {deliverAndRetainPass, captureAndVerifyVisiblePass} from './replay-checkpoints';
export {readDisplay, retainAndVerifyEnvironment} from './replay-environment';
export {finishVisible, runVisibleControls} from './replay-report';
