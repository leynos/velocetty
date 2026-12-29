/**
 * @file E2E-KB-0 to E2E-KB-4: keybindings storage, migration, and reload.
 * Usage: set RUN_E2E=1 after `bun run test:e2e:prepare` has built `dist/app`.
 */
import {existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import {expect} from 'bun:test';

import {USER_FILE_MAX_BYTES} from '@shared/config/bounded-file-policy';
import {E2E_PROBE_SHORTCUT} from '../../app/config/e2e-keymap-probe';
import {createIsolatedE2EEnvironment} from './electron-e2e-helpers';
import {
  commandExecutedMarker,
  configFilesIn,
  e2eTest,
  launchApp,
  legacyHyperConfig,
  noRecreationWaitMs,
  platformDefaultShortcut,
  pressUntilExecuted,
  pressWithoutCommand,
  probeMarker,
  replaceFileAtomically,
  scenarioTimeoutMs,
  sleep
} from './keybindings-e2e-harness';

e2eTest(
  'E2E-KB-0 a fresh install creates both files in the Velocetty tree only',
  async () => {
    const environment = await createIsolatedE2EEnvironment();
    try {
      const app = await launchApp(environment);
      try {
        await app.waitFor({description: 'the config watcher', matcher: /\[e2e\] config-watcher-ready/});
        expect(existsSync(path.join(environment.velocettyConfigDir, 'config.json5'))).toBe(true);
        expect(existsSync(path.join(environment.velocettyConfigDir, 'keybindings.json5'))).toBe(true);
        expect(await configFilesIn({directory: environment.hyperConfigDir})).toEqual([]);
      } finally {
        await app.stop();
      }
    } finally {
      await environment.cleanup();
    }
  },
  scenarioTimeoutMs
);

e2eTest(
  'E2E-KB-1 migrates legacy Hyper keymaps without touching the Hyper tree',
  async () => {
    const environment = await createIsolatedE2EEnvironment();
    try {
      const hyperConfigPath = await environment.seedFile({
        configDir: environment.hyperConfigDir,
        contents: legacyHyperConfig({keymaps: `{'window:new': '${E2E_PROBE_SHORTCUT}'}`}),
        fileName: 'config.json5'
      });
      const hyperBytesBefore = await fs.readFile(hyperConfigPath);

      const app = await launchApp(environment);
      try {
        const keybindingsLine = await app.waitFor({
          description: 'the keybindings path marker',
          matcher: /\[e2e\] keybindings-path .+/
        });
        expect(keybindingsLine).toBe(
          `[e2e] keybindings-path ${path.join(environment.velocettyConfigDir, 'keybindings.json5')}`
        );
        const configPathLine = await app.waitFor({
          description: 'the config path marker',
          matcher: /\[e2e\] config-path .+/
        });
        expect(configPathLine).toBe(`[e2e] config-path ${hyperConfigPath}`);
        await app.waitFor({
          description: 'the migrated keymap',
          matcher: probeMarker({shortcut: E2E_PROBE_SHORTCUT, status: 'applied'})
        });

        const seeded = await fs.readFile(path.join(environment.velocettyConfigDir, 'keybindings.json5'), 'utf8');
        expect(seeded).toContain(E2E_PROBE_SHORTCUT);
        expect(await configFilesIn({directory: environment.hyperConfigDir})).toEqual(['config.json5']);
        const hyperBytesAfter = await fs.readFile(hyperConfigPath);
        expect(hyperBytesAfter.equals(hyperBytesBefore)).toBe(true);
      } finally {
        await app.stop();
      }
    } finally {
      await environment.cleanup();
    }
  },
  scenarioTimeoutMs
);

e2eTest(
  'E2E-KB-2 to E2E-KB-4 hot reload, invalid files, and deletion',
  async () => {
    const environment = await createIsolatedE2EEnvironment();
    const keybindingsPath = path.join(environment.velocettyConfigDir, 'keybindings.json5');
    try {
      await environment.seedFile({
        configDir: environment.hyperConfigDir,
        contents: legacyHyperConfig({keymaps: `{'window:new': '${E2E_PROBE_SHORTCUT}'}`}),
        fileName: 'config.json5'
      });

      const app = await launchApp(environment);
      try {
        await app.waitFor({description: 'the config watcher', matcher: /\[e2e\] config-watcher-ready/});
        await app.waitFor({
          description: 'the seeded keymap',
          matcher: probeMarker({shortcut: E2E_PROBE_SHORTCUT, status: 'applied'})
        });

        await fs.writeFile(keybindingsPath, `{'window:new': 'ctrl+alt+shift+m'}`, 'utf8');
        await app.waitFor({
          description: 'the first hot reload',
          matcher: probeMarker({shortcut: 'ctrl+alt+shift+m', status: 'applied'})
        });

        await replaceFileAtomically({contents: `{'window:new': 'ctrl+alt+shift+k'}`, filePath: keybindingsPath});
        await app.waitFor({
          description: 'the atomic-replace reload',
          matcher: probeMarker({shortcut: 'ctrl+alt+shift+k', status: 'applied'})
        });

        await fs.writeFile(keybindingsPath, `{'window:new':`, 'utf8');
        await app.waitFor({
          description: 'the last-known-good reload',
          matcher: probeMarker({shortcut: 'ctrl+alt+shift+k', status: 'kept'})
        });

        await fs.rm(keybindingsPath);
        const defaultShortcut = await platformDefaultShortcut();
        await app.waitFor({
          description: 'the deletion reload',
          matcher: probeMarker({shortcut: defaultShortcut, status: 'applied'})
        });

        await sleep(noRecreationWaitMs);
        expect(existsSync(keybindingsPath)).toBe(false);
      } finally {
        await app.stop();
      }
    } finally {
      await environment.cleanup();
    }
  },
  scenarioTimeoutMs
);

e2eTest(
  'E2E-KB-5 a reloaded shortcut runs its command, and an invalid file does not stop it',
  async () => {
    const environment = await createIsolatedE2EEnvironment();
    const keybindingsPath = path.join(environment.velocettyConfigDir, 'keybindings.json5');
    const editedShortcut = 'ctrl+alt+shift+m';
    const command = 'window:new';
    try {
      await environment.seedFile({
        configDir: environment.hyperConfigDir,
        contents: legacyHyperConfig({keymaps: `{'window:new': '${E2E_PROBE_SHORTCUT}'}`}),
        fileName: 'config.json5'
      });

      const app = await launchApp(environment);
      try {
        await app.waitFor({
          description: 'the seeded keymap',
          matcher: probeMarker({shortcut: E2E_PROBE_SHORTCUT, status: 'applied'})
        });

        // The seeded binding runs its command before the file is replaced, so
        // the silence after the replacement is a change in binding rather than
        // a lane that never worked.
        await pressUntilExecuted({app, command, shortcut: E2E_PROBE_SHORTCUT});

        await replaceFileAtomically({
          contents: `{'window:new': '${editedShortcut}'}`,
          filePath: keybindingsPath
        });
        await app.waitFor({
          description: 'the edited keymap',
          matcher: probeMarker({shortcut: editedShortcut, status: 'applied'})
        });

        // The replaced binding no longer runs the command. The probe records
        // the commands emitted while it dispatches the key event, so `unbound`
        // means this press emitted none: the binding itself is gone rather
        // than a marker an earlier press might have left behind. The edited
        // chord then runs its command exactly once. Each earlier press also
        // waited for its command's main-process completion before replying, so
        // the delta below cannot be supplied by a marker that press left in
        // flight.
        const executedBeforeReplacement = app.count(commandExecutedMarker(command));
        await pressWithoutCommand({app, shortcuts: [E2E_PROBE_SHORTCUT]});
        await pressUntilExecuted({app, command, shortcut: editedShortcut});
        expect(app.count(commandExecutedMarker(command)) - executedBeforeReplacement).toBe(1);

        await fs.writeFile(keybindingsPath, `{'window:new':`, 'utf8');
        await app.waitFor({
          description: 'the invalid file keeping the working keymap',
          matcher: probeMarker({shortcut: editedShortcut, status: 'kept'})
        });

        // The rejected file must not have rebound the old chord either, and it
        // must not have unbound the shortcut that still works. As above, each
        // press is credited with the command it emitted itself: the old chord
        // emits none and the edited chord emits `window:new`, and the count
        // shows the edited chord ran exactly once.
        const executedBeforeInvalidReload = app.count(commandExecutedMarker(command));
        await pressWithoutCommand({app, shortcuts: [E2E_PROBE_SHORTCUT]});
        await pressUntilExecuted({app, command, shortcut: editedShortcut});
        expect(app.count(commandExecutedMarker(command)) - executedBeforeInvalidReload).toBe(1);
      } finally {
        await app.stop();
      }
    } finally {
      await environment.cleanup();
    }
  },
  scenarioTimeoutMs
);

e2eTest(
  'E2E-KB-6 an oversized keybindings reload keeps the accepted keymap and file bytes',
  async () => {
    const environment = await createIsolatedE2EEnvironment();
    const keybindingsPath = path.join(environment.velocettyConfigDir, 'keybindings.json5');
    const replacement = `{'window:new': 'ctrl+alt+shift+m'}\n`;
    const oversized = `${replacement}${' '.repeat(USER_FILE_MAX_BYTES.keybindings + 1 - Buffer.byteLength(replacement))}`;
    try {
      await environment.seedFile({
        configDir: environment.hyperConfigDir,
        contents: legacyHyperConfig({keymaps: `{'window:new': '${E2E_PROBE_SHORTCUT}'}`}),
        fileName: 'config.json5'
      });

      const app = await launchApp(environment);
      try {
        await app.waitFor({description: 'the config watcher', matcher: /\[e2e\] config-watcher-ready/});
        await app.waitFor({
          description: 'the initially accepted keymap',
          matcher: probeMarker({shortcut: E2E_PROBE_SHORTCUT, status: 'applied'})
        });

        await replaceFileAtomically({contents: oversized, filePath: keybindingsPath});
        await app.waitFor({
          description: 'the last-known-good keymap after oversized reload',
          matcher: probeMarker({shortcut: E2E_PROBE_SHORTCUT, status: 'kept'})
        });

        const fileAfterReload = await fs.readFile(keybindingsPath);
        expect(fileAfterReload.equals(Buffer.from(oversized))).toBe(true);
      } finally {
        await app.stop();
      }
    } finally {
      await environment.cleanup();
    }
  },
  scenarioTimeoutMs
);

e2eTest(
  'a relaunch reads the persisted edit and rewrites nothing',
  async () => {
    // The legacy value differs from the persisted one, so a relaunch that
    // re-migrated instead of reading the file could not pass by coincidence.
    const legacyShortcut = 'ctrl+alt+shift+j';
    const editedShortcut = 'ctrl+alt+shift+q';
    const environment = await createIsolatedE2EEnvironment();
    try {
      const hyperConfigPath = await environment.seedFile({
        configDir: environment.hyperConfigDir,
        contents: legacyHyperConfig({keymaps: `{'window:new': '${legacyShortcut}'}`}),
        fileName: 'config.json5'
      });
      const keybindingsPath = await environment.seedFile({
        configDir: environment.velocettyConfigDir,
        contents: `{'window:new': '${E2E_PROBE_SHORTCUT}'}`,
        fileName: 'keybindings.json5'
      });
      const configBefore = await fs.readFile(hyperConfigPath);

      const firstLaunch = await launchApp(environment);
      try {
        await firstLaunch.waitFor({
          description: 'the restored keymap',
          matcher: probeMarker({shortcut: E2E_PROBE_SHORTCUT, status: 'applied'})
        });
      } finally {
        await firstLaunch.stop();
      }

      await replaceFileAtomically({contents: `{'window:new': '${editedShortcut}'}`, filePath: keybindingsPath});
      const keybindingsAfterEdit = await fs.readFile(keybindingsPath);

      const secondLaunch = await launchApp(environment);
      try {
        await secondLaunch.waitFor({
          description: 'the persisted edit',
          matcher: probeMarker({shortcut: editedShortcut, status: 'applied'})
        });
      } finally {
        await secondLaunch.stop();
      }

      const keybindingsStatBeforeThirdLaunch = await fs.stat(keybindingsPath);
      const thirdLaunch = await launchApp(environment);
      try {
        await thirdLaunch.waitFor({
          description: 'the persisted edit after a relaunch',
          matcher: probeMarker({shortcut: editedShortcut, status: 'applied'})
        });
      } finally {
        await thirdLaunch.stop();
      }

      const keybindingsAfterThirdLaunch = await fs.readFile(keybindingsPath);
      const keybindingsStatAfter = await fs.stat(keybindingsPath);
      const configAfter = await fs.readFile(hyperConfigPath);
      expect(keybindingsAfterThirdLaunch.equals(keybindingsAfterEdit)).toBe(true);
      expect(keybindingsStatAfter.mtimeMs).toBe(keybindingsStatBeforeThirdLaunch.mtimeMs);
      expect(configAfter.equals(configBefore)).toBe(true);
    } finally {
      await environment.cleanup();
    }
  },
  scenarioTimeoutMs * 2
);
