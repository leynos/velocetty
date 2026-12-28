/** @file Package a staged Linux build with nFPM. Run bun bin/package-linux.ts after make build-fast. */
import {constants} from 'node:fs';
import {access} from 'node:fs/promises';
import path from 'node:path';
import {appBuilderPath} from 'app-builder-bin';
import {version} from '../app/package.json';

type Architecture = 'amd64' | 'arm64';

/** Example: an x86-64 ELF executable maps to nFPM's amd64. */
export function packageArchitecture(header: Uint8Array): Architecture {
  const elf64 = [127, 69, 76, 70, 2, 1];
  if (header.length < 20 || !elf64.every((byte, index) => header[index] === byte)) {
    throw new Error('Expected a little-endian ELF64 binary');
  }
  const machine = new DataView(header.buffer, header.byteOffset, header.length).getUint16(18, true);
  if (machine === 62) return 'amd64';
  if (machine === 183) return 'arm64';
  throw new Error('Unsupported Linux package architecture');
}

async function readArchitecture(file: string) {
  const bytes = await Bun.file(file).slice(0, 20).arrayBuffer();
  return packageArchitecture(new Uint8Array(bytes));
}

function linuxTarget(label: string) {
  if (label === 'x64') return {stage: 'dist/linux-unpacked', arch: 'amd64'};
  if (label === 'arm64') return {stage: 'dist/linux-arm64-unpacked', arch: 'arm64'};
  throw new Error('Expected Linux x64 or arm64');
}

// Use the same icon-set conversion as electron-builder's LinuxTargetHelper.
function prepareIcons() {
  const args = ['icon', '--format', 'set', '--root', path.resolve('build'), '--root', process.cwd()];
  const result = Bun.spawnSync([appBuilderPath, ...args, '--out', path.resolve('dist/.icon-set')], {stderr: 'inherit'});
  if (!result.success) throw new Error('Failed to prepare Linux desktop icons');
}

// nFPM expands metadata variables but treats tree source paths literally.
async function stageManifest(stage: string, label: string) {
  const template = await Bun.file('build/linux/nfpm.yaml').text();
  const config = `dist/nfpm-${label}.yaml`;
  await Bun.write(config, template.replace(`\${PACKAGE_STAGE}`, stage));
  return config;
}

// The native Linux launcher keeps the public path stable while moving the ELF beside it.
async function electronEntry(stage: string) {
  const runtime = path.join(stage, 'hyper-electron');
  if (!(await Bun.file(runtime).exists())) return 'hyper';
  const entry = path.join(stage, 'hyper');
  const bin = path.join(stage, 'resources/bin');
  await Promise.all([
    access(entry, constants.X_OK),
    access(runtime, constants.X_OK),
    access(path.join(bin, 'hyper-start.mjs'), constants.R_OK),
    access(path.join(bin, 'hyper-ozone.mjs'), constants.R_OK)
  ]);
  const launcher = await Bun.file(path.join(bin, 'hyper-launch')).text();
  if (!launcher || (await Bun.file(entry).text()) !== launcher) throw new Error('Unexpected Linux launcher');
  return 'hyper-electron';
}

async function checkBinaries(stage: string, arch: string) {
  const [electron, bun] = await Promise.all(
    [await electronEntry(stage), 'resources/bin/bun'].map((file) => readArchitecture(path.join(stage, file)))
  );
  if (electron !== bun) throw new Error('Bundled Bun and Electron architectures differ');
  if (electron !== arch) throw new Error('Staged Electron does not match the requested architecture');
}

async function verifiedPackager() {
  const nfpm = path.resolve('target/bin/nfpm');
  if (!(await Bun.file(nfpm).exists())) throw new Error('Missing nFPM. Run sh bin/install-nfpm.sh.');
  const check = Bun.spawnSync([nfpm, '--version']);
  if (!check.success || !/^GitVersion:[ \t]+2\.49\.0$/m.test(check.stdout.toString())) {
    throw new Error('Expected nFPM 2.49.0 from sh bin/install-nfpm.sh');
  }
  return nfpm;
}

/** Example: packageLinux('arm64') builds both formats from linux-arm64-unpacked. */
export async function packageLinux(label: string = process.arch) {
  const {stage, arch} = linuxTarget(label);
  await checkBinaries(stage, arch);
  const nfpm = await verifiedPackager();
  prepareIcons();
  const config = await stageManifest(stage, label);
  const env = {...process.env, PACKAGE_STAGE: stage, PACKAGE_ARCH: arch, PACKAGE_VERSION: version};
  for (const format of ['deb', 'rpm']) {
    const target = `dist/Hyper-${version}-${label}.${format}`;
    const result = Bun.spawnSync([nfpm, 'package', '-f', config, '-p', format, '-t', target], {
      env,
      stdout: 'inherit',
      stderr: 'inherit'
    });
    if (!result.success) throw new Error(`nFPM failed to create ${target}`);
  }
}
if (import.meta.main) await packageLinux(process.argv[2]);
