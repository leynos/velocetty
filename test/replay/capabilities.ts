/**
 * @file Compose the width probe with the filmstrip launcher and local file adapters.
 * Run this Linux CLI once per packaged build as described in the terminal matrix.
 */
import path from 'node:path';
import {filmstripLaunch, runProbe, parseProbeArguments} from './launch';
import {seedCapabilities, createEvidence} from './capability-files';
import {captureCapabilities} from './capability-session';

const [destination, entry, binary, revision] = process.argv.slice(2);
if (!destination || !entry || !binary || !revision) throw new Error('Supply destination, entry, binary and revision');
const options = parseProbeArguments([
  destination,
  entry,
  path.resolve(binary),
  revision === '6.0' ? 'dom' : 'canvas',
  revision
]);
let evidence: ReturnType<typeof createEvidence> | undefined;
await runProbe(
  options,
  async (probe) => {
    if (!evidence) throw new Error('Missing capability profile');
    await captureCapabilities(probe, evidence);
  },
  {
    ...filmstripLaunch,
    async seedProfile(profile) {
      await seedCapabilities(profile, {
        width: path.resolve(import.meta.dir, '../../target/width'),
        cursor: path.join(import.meta.dir, 'cursor.py'),
        samples: path.join(import.meta.dir, 'width-samples.py')
      });
      evidence = createEvidence(destination, profile.tempHome);
    },
    launch: (options) => filmstripLaunch.launch({...options, env: {...options?.env, LANG: 'C.UTF-8'}})
  }
);
