/** @file Parse HiDPI launch options and scope the disposable Electron profile to one measurement. */
import path from 'node:path';
import {z} from 'zod';
import type {_electron, ElectronApplication} from 'playwright';
import {type createIsolatedE2EEnvironment, resolveLaunchConfig} from '../../e2e/electron-e2e-helpers';

const trial = z.tuple([z.string().min(1), z.enum(['default', 'x11', 'wayland']), z.enum(['canvas', 'webgl', 'dom'])]);
const supportedScale = z.enum(['1', '2']).optional();

function readScale(value: string | undefined) {
  const parsed = supportedScale.safeParse(value);
  if (!parsed.success) throw new Error('Only synthetic 1× and 2× controls are supported');
  return parsed.data;
}

// Only the synthetic Linux CI fixture uses the shared E2E launch policy.
function syntheticLaunchArgs(env: Readonly<Record<string, string | undefined>>) {
  if (env.HIDPI_EXECUTABLE !== undefined) return [];
  if (env.CI !== 'true' || env.HIDPI_E2E !== '1') return [];
  return resolveLaunchConfig({platform: 'linux', ci: env.CI}).launchArgs;
}

/** Example: configuration(['out', 'default', 'canvas'], {}) selects the unforced launch. */
export function configuration(argv: string[], env: Readonly<Record<string, string | undefined>>) {
  const options = trial.safeParse(argv);
  if (!options.success) throw new Error('Expected a new evidence folder, default|x11|wayland and canvas|webgl|dom');
  const [directory, backend, renderer] = options.data;
  const scale = readScale(env.HIDPI_FORCE_SCALE);
  const binary = env.HIDPI_EXECUTABLE;
  const args = [
    ...syntheticLaunchArgs(env),
    ...(backend === 'default' ? [] : [`--ozone-platform=${backend}`]),
    ...(scale ? [`--force-device-scale-factor=${scale}`] : []),
    ...(env.HIDPI_SWIFTSHADER === '1' ? ['--use-angle=swiftshader'] : []),
    ...(binary ? [] : ['dist/app/e2e-entry.mjs'])
  ];

  return {
    fontFamily: z.enum(['DejaVu Sans Mono', 'Adwaita Mono']).default('DejaVu Sans Mono').parse(env.HIDPI_FONT),
    environment: {LANG: 'C.UTF-8', RUN_E2E: '1', SHELL: '/bin/bash', WAYLAND_DEBUG: 'client'},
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

/** Example: launch(config, ports, measure) closes Electron and removes the profile even on failure. */
export async function launch(
  config: Configuration,
  ports: {launch: typeof _electron.launch; createProfile: typeof createIsolatedE2EEnvironment},
  measure: (app: ElectronApplication, home: string, config: Configuration) => Promise<void>
) {
  const {renderer, binary, args} = config;
  const profile = await ports.createProfile();
  try {
    await profile.seedFile({
      configDir: profile.velocettyConfigDir,
      fileName: 'config.json5',
      contents: JSON.stringify({
        config: {
          shell: '/bin/bash',
          shellArgs: ['--noprofile', '--norc'],
          fontFamily: config.fontFamily,
          fontSize: 14,
          imageSupport: true,
          webGLRenderer: renderer === 'webgl',
          webGLRendererMaxContexts: 1
        },
        plugins: [],
        localPlugins: []
      })
    });
    const app = await ports.launch({
      executablePath: path.resolve(binary ?? 'node_modules/electron/dist/electron'),
      args,
      env: {...profile.env, ...config.environment}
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
