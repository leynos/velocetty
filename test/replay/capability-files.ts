/**
 * @file Bind the capability driver to its disposable profile and evidence directory.
 * The PTY sees only the seeded scripts. The driver copies reports before profile cleanup.
 */
import path from 'node:path';
import type {PtyFiles} from './pty-files';
import type {PtyWaitPorts} from './pty-options';
import type {JsonValue} from './filmstrip';
import type {Probe, RunProbePorts} from './launch';

export type CapabilityPorts = Readonly<{
  read: (path: string) => Promise<JsonValue>;
  write: (path: string, data: string) => Promise<void>;
  copy: (source: string, destination: string) => Promise<void>;
  link: (source: string, destination: string) => Promise<void>;
  exists: PtyFiles['exists'];
  wait: PtyWaitPorts['condition'];
}>;

type Profile = Parameters<RunProbePorts['seedProfile']>[0];

/** Example: seedCapabilities(profile, paths, ports) installs the Bash command used by the live terminal. */
export async function seedCapabilities(
  profile: Profile,
  paths: {width: string; cursor: string; samples: string},
  ports: CapabilityPorts
) {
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
  await ports.link(paths.width, home('detect'));
  await ports.copy(paths.cursor, home('cursor.py'));
  await ports.copy(paths.samples, home('width-samples.py'));
  await ports.write(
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

const retainedFiles = [
  'samples.json',
  'widths.json',
  'cursor.json',
  'checksum.json',
  'status',
  'cursor-error',
  'width-error'
] as const;
type RetainedFile = (typeof retainedFiles)[number];
type CaptureFile = 'runtime.json' | 'screens.json' | 'frames.json';
type SignalFile = 'done' | `${string}.ready` | `${string}.ack`;

/** Example: createEvidence(probe, ports) keeps checkpoint files private to a single run. */
export function createEvidence(
  {destination, home: directory}: Pick<Probe, 'destination' | 'home'>,
  ports: CapabilityPorts
) {
  const home = (file: RetainedFile | SignalFile) => path.join(directory, file);
  const output = (file: RetainedFile | CaptureFile) => path.join(destination, file);
  const exists = (file: RetainedFile | SignalFile) => ports.exists(home(file));
  return {
    wait: (key: string) => ports.wait(() => exists(`${key}.ready`), 15_000, `Missing checkpoint ${key}`),
    acknowledge: (key: string) => ports.write(home(`${key}.ack`), ''),
    complete: () => ports.wait(() => exists('done'), 180_000, 'Width probe failed'),
    write: (file: CaptureFile, data: unknown) => ports.write(output(file), JSON.stringify(data)),
    read: (file: RetainedFile) => ports.read(output(file)),
    failed: () => exists('status'),
    retain: async () => {
      for (const file of retainedFiles) {
        if (await exists(file)) await ports.copy(home(file), output(file));
      }
    }
  };
}
