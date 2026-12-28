/** @file Parse HiDPI launch options and scope the disposable Electron profile to one measurement. */
import path from 'node:path';
import {z} from 'zod';
import {_electron, type ElectronApplication} from 'playwright';
import {createIsolatedE2EEnvironment} from '../../e2e/electron-e2e-helpers';

const trial = z.tuple([z.string().min(1), z.enum(['default', 'x11', 'wayland']), z.enum(['canvas', 'webgl'])]);
const supportedScale = z.enum(['1', '2']).optional();

function readScale(value: string | undefined) {
  const parsed = supportedScale.safeParse(value);
  if (!parsed.success) throw new Error('Only synthetic 1× and 2× controls are supported');
  return parsed.data;
}

/** Example: configuration(['out', 'default', 'canvas'], {}) selects the unforced launch. */
export function configuration(argv: string[], env: Readonly<Record<string, string | undefined>>) {
  const options = trial.safeParse(argv);
  if (!options.success) throw new Error('Expected a new evidence folder, default|x11|wayland and canvas|webgl');
  const [directory, backend, renderer] = options.data;
  const scale = readScale(env.HIDPI_FORCE_SCALE);
  const binary = env.HIDPI_EXECUTABLE;
  const args = [
    ...(backend === 'default' ? [] : [`--ozone-platform=${backend}`]),
    ...(scale ? [`--force-device-scale-factor=${scale}`] : []),
    ...(env.HIDPI_SWIFTSHADER === '1' ? ['--use-angle=swiftshader'] : []),
    ...(binary ? [] : ['dist/app/e2e-entry.mjs'])
  ];

  return {
    directory,
    backend,
    renderer,
    args,
    binary,
    hostCapture: env.HIDPI_HOST_CAPTURE === '1',
    reference: env.HIDPI_REFERENCE_1X
  };
}

export type Configuration = ReturnType<typeof configuration>;

/** Example: launch(config, measure) closes Electron and removes the profile even on failure. */
export async function launch(
  config: Configuration,
  measure: (app: ElectronApplication, home: string, config: Configuration) => Promise<void>
) {
  const {renderer, binary, args} = config;
  const profile = await createIsolatedE2EEnvironment();
  try {
    await profile.seedFile({
      configDir: profile.velocettyConfigDir,
      fileName: 'config.json5',
      contents: JSON.stringify({
        config: {
          shell: '/bin/bash',
          shellArgs: ['--noprofile', '--norc'],
          fontFamily: 'DejaVu Sans Mono',
          fontSize: 14,
          imageSupport: true,
          webGLRenderer: renderer === 'webgl',
          webGLRendererMaxContexts: 1
        },
        plugins: [],
        localPlugins: []
      })
    });
    const app = await _electron.launch({
      executablePath: path.resolve(binary ?? 'node_modules/electron/dist/electron'),
      args,
      env: {...profile.env, LANG: 'C.UTF-8', RUN_E2E: '1', SHELL: '/bin/bash', WAYLAND_DEBUG: 'client'}
    });
    try {
      await measure(app, profile.tempHome, config);
    } finally {
      await app.close();
    }
  } finally {
    await profile.cleanup();
  }
}
