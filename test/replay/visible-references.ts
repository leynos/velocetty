/**
 * @file Keep the calibrated baseline and pinned fixture at the replay boundary.
 * `visible-ports.ts` imports these references when it composes the concrete
 * visible-pass adapters, keeping expected data separate from capture logic.
 */
export {default as baseline} from './baseline.json';
export {default as fixture} from './fixtures/synthetic-v1/manifest.json';
