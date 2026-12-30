/**
 * @file Build the isolated terminal profile used by context-pool replay.
 *
 * `pool-launch.ts` supplies this profile to the shared startup lifecycle. The
 * renderer policy is resolved by `pool-options.ts`, while this module translates
 * the selected options into the actual shell, add-ons and terminal settings.
 */
import {shellCommand, type PoolOptions} from './pool-options';

/** Example: --disable-gpu still requests WebGL so startup must exercise fallback. */
export function poolProfile(options: PoolOptions) {
  return {
    config: {
      shell: '/bin/bash',
      shellArgs: ['--noprofile', '--norc', '-c', shellCommand],
      webGLRendererMaxContexts: options.cap,
      webGLRenderer: options.renderer === 'webgl' || options.disableGPU,
      fontFamily: 'DejaVu Sans Mono',
      fontSize: 14
    },
    plugins: [],
    localPlugins: []
  };
}
