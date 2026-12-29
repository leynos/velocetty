/**
 * @file Bind the capability driver to its disposable profile and evidence directory.
 * The PTY sees only the seeded scripts. The driver copies reports before profile cleanup.
 */
import {copyFile, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import type {RunProbePorts} from './launch';

type Profile = Parameters<RunProbePorts['seedProfile']>[0];

/** Example: seedCapabilities(profile, paths) installs the Bash command used by the live terminal. */
export async function seedCapabilities(profile: Profile, paths: {width: string; cursor: string; samples: string}) {
  const home = (file: string) => path.join(profile.tempHome, file);
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({
      config: {
        shell: '/bin/bash',
        shellArgs: ['--noprofile', '--norc'],
        fontFamily: 'DejaVu Sans Mono',
        fontSize: 14,
        webGLRenderer: false
      },
      plugins: [],
      localPlugins: []
    })
  });
  await symlink(paths.width, home('detect'));
  await copyFile(paths.cursor, home('cursor.py'));
  await copyFile(paths.samples, home('width-samples.py'));
  await writeFile(
    home('measure'),
    [
      'set -eu',
      'cd "$HOME"',
      'python3 cursor.py 2>cursor-error || { touch done; exit 1; }',
      'env -u NO_COLOR -u CLICOLOR ./detect/bin/python width-samples.py samples.json 2>width-error --stream stdout --no-terminal-test --no-languages-test --limit-codepoints 12 --limit-category-time 15 --timeout-query 0.5 --save-json widths.json || echo "$?" > status',
      'touch done'
    ].join('\n')
  );
}

/** Example: createEvidence(dir, home) keeps checkpoint files private to a single run. */
export function createEvidence(destination: string, directory: string) {
  const home = (file: string) => path.join(directory, file);
  const output = (file: string) => path.join(destination, file);
  const exists = (file: string) => Bun.file(home(file)).exists();
  return {
    wait: (key: string) => waitForCondition(() => exists(`${key}.ready`), 15_000, `Missing checkpoint ${key}`),
    acknowledge: (key: string) => writeFile(home(`${key}.ack`), ''),
    complete: () => waitForCondition(() => exists('done'), 180_000, 'Width probe failed'),
    write: (file: string, data: unknown) => writeFile(output(file), JSON.stringify(data)),
    read: async (file: string) => z.json().parse(await Bun.file(output(file)).json()),
    failed: () => exists('status'),
    retain: async () => {
      for (const file of [
        'samples.json',
        'widths.json',
        'cursor.json',
        'checksum.json',
        'status',
        'cursor-error',
        'width-error'
      ]) {
        if (await Bun.file(home(file)).exists()) await copyFile(home(file), path.join(destination, file));
      }
    }
  };
}
