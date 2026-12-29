/**
 * @file Compose the width probe with the filmstrip launcher and local file adapters.
 * Run this Linux CLI once per packaged build as described in the terminal matrix.
 */
import path from 'node:path';
import {z} from 'zod';
import {copyFile, symlink, writeFile} from 'node:fs/promises';
import {waitForPtyCondition} from './pty-runtime';
import {filmstripLaunch, runProbe, parseProbeArguments} from './launch';
import {seedCapabilities, type CapabilityPorts} from './capability-files';
import {capabilityWork} from './capability-session';

const [destination, entry, binary, revision] = process.argv.slice(2);
if (!destination || !entry || !binary || !revision) throw new Error('Supply destination, entry, binary and revision');
const options = parseProbeArguments([
  destination,
  entry,
  path.resolve(binary),
  revision === '6.0' ? 'dom' : 'canvas',
  revision
]);
const ports: CapabilityPorts = {
  read: async (file) => z.json().parse(await Bun.file(file).json()),
  write: writeFile,
  copy: copyFile,
  link: symlink,
  exists: (file) => Bun.file(file).exists(),
  wait: waitForPtyCondition
};

await runProbe(options, capabilityWork(ports), {
  ...filmstripLaunch,
  async seedProfile(profile) {
    await seedCapabilities(
      profile,
      {
        width: path.resolve(import.meta.dir, '../../target/width'),
        cursor: path.join(import.meta.dir, 'cursor.py'),
        samples: path.join(import.meta.dir, 'width-samples.py')
      },
      ports
    );
  },
  launch: (options) => filmstripLaunch.launch({...options, env: {...options?.env, LANG: 'C.UTF-8'}})
});
