/**
 * @file Launch one short rapid PTY comparison with an isolated Electron profile.
 * The visible case is the reference; recovery cases deliver the same bytes while hidden.
 */
import path from 'node:path';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment} from '../e2e/electron-e2e-helpers';
import {runRapidReplay, type RapidMode} from './rapid-run';

const modes = ['visible', 'hidden', 'minimized', 'over-pool'] as const;
function isRapidMode(value: string): value is RapidMode {
  return modes.some((mode) => mode === value);
}

/** Example: parseRapidArguments(['evidence/rapid', 'hidden']) selects a hidden-tab run. */
export function parseRapidArguments(args: readonly string[]) {
  const [destination, requestedMode = 'visible', extra] = args;
  if (!destination || extra) throw new Error('Pass an evidence directory and at most one mode');
  if (!isRapidMode(requestedMode)) throw new Error(`Unknown rapid mode: ${requestedMode}`);
  return {destination, mode: requestedMode};
}

async function main() {
  const {destination, mode} = parseRapidArguments(process.argv.slice(2));
  const profile = await createIsolatedE2EEnvironment();
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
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
          webGLRenderer: true,
          webGLRendererMaxContexts: 1
        },
        plugins: [],
        localPlugins: []
      })
    });
    app = await _electron.launch({
      executablePath: path.resolve('node_modules/electron/dist/electron'),
      args: [
        '--no-sandbox',
        '--force-device-scale-factor=1',
        '--use-angle=swiftshader',
        path.resolve('dist/app/e2e-entry.mjs')
      ],
      env: {
        ...profile.env,
        FONTCONFIG_FILE: path.resolve('test/replay/fonts.conf'),
        LANG: 'C.UTF-8',
        LC_ALL: 'C.UTF-8',
        LC_CTYPE: 'C.UTF-8',
        RUN_E2E: '1'
      }
    });
    const report = await runRapidReplay({
      app,
      home: profile.tempHome,
      destination,
      mode,
      now: () => performance.now()
    });
    console.log(JSON.stringify({mode: report.mode, comparison: report.comparison, timingMs: report.timingMs}));
  } finally {
    try {
      if (app) await app.close();
    } finally {
      await profile.cleanup();
    }
  }
}

if (import.meta.main) await main();
