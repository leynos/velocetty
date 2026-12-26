/** @file Package a staged Linux build with nFPM. Run bun bin/package-linux.ts after make build-fast. */
import {version} from '../app/package.json';

type Architecture = 'amd64' | 'arm64';

/** Example: an x86-64 ELF executable maps to nFPM's amd64. */
export function packageArchitecture(header: Uint8Array): Architecture {
  const elf64 = [127, 69, 76, 70, 2, 1];
  if (!elf64.every((byte, index) => header[index] === byte)) throw new Error('Expected a little-endian ELF64 binary');
  const machine = new DataView(header.buffer, header.byteOffset, header.length).getUint16(18, true);
  if (machine === 62) return 'amd64';
  if (machine === 183) return 'arm64';
  throw new Error('Unsupported Linux package architecture');
}

async function readArchitecture(file: string) {
  const bytes = await Bun.file('dist/linux-unpacked/' + file)
    .slice(0, 20)
    .arrayBuffer();
  return packageArchitecture(new Uint8Array(bytes));
}

/** Example: packageLinux() produces a deb and an rpm from the same staged payload. */
async function packageLinux() {
  const [arch, bunArch] = await Promise.all(['hyper', 'resources/bin/bun'].map((file) => readArchitecture(file)));
  if (arch !== bunArch) throw new Error('Bundled Bun and Electron architectures differ');
  const label = arch === 'amd64' ? 'x64' : 'arm64';
  const env = {...process.env, PACKAGE_ARCH: arch, PACKAGE_VERSION: version};
  for (const format of ['deb', 'rpm']) {
    const target = `dist/Hyper-${version}-${label}.${format}`;
    const result = Bun.spawnSync(['nfpm', 'package', '-f', 'build/linux/nfpm.yaml', '-p', format, '-t', target], {
      env,
      stdout: 'inherit',
      stderr: 'inherit'
    });
    if (!result.success) throw new Error(`nFPM failed to create ${target}`);
  }
}
if (import.meta.main) await packageLinux();
