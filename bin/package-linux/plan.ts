/**
 * @file Plan Linux packages from staged ELF headers and the nFPM manifest template.
 * The driver supplies the target, bytes and package version. No host state is consulted here.
 */
import {weeklyRpmVersion} from './weekly-version';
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

/** Example: linuxTarget('arm64') selects electron-builder's own Arm64 directory. */
export function linuxTarget(label: string) {
  if (label === 'x64') return {label, stage: 'dist/linux-unpacked', arch: 'amd64'} as const;
  if (label === 'arm64') return {label, stage: 'dist/linux-arm64-unpacked', arch: 'arm64'} as const;
  throw new Error('Expected Linux x64 or arm64');
}

type PlanInput = Readonly<{
  target: ReturnType<typeof linuxTarget>;
  packageStage: string;
  iconStage: string;
  sandboxHelper: string;
  electron: Uint8Array;
  chromeSandbox: Uint8Array;
  bun: Uint8Array;
  template: string;
  version: string;
  weeklyTag?: string | undefined;
}>;

/** Example: matching x64 headers produce a deb and an rpm sharing the amd64 manifest. */
export function planPackages({
  target,
  packageStage,
  iconStage,
  sandboxHelper,
  electron,
  chromeSandbox,
  bun,
  template,
  version,
  weeklyTag
}: PlanInput) {
  const {label, arch} = target;
  const runtime = packageArchitecture(electron);
  if (runtime !== packageArchitecture(bun)) throw new Error('Bundled Bun and Electron architectures differ');
  if (runtime !== arch) throw new Error('Staged Electron does not match the requested architecture');
  if (runtime !== packageArchitecture(chromeSandbox)) {
    throw new Error('Staged Chromium sandbox helper does not match the requested architecture');
  }

  // nFPM expands metadata variables but treats tree source paths literally.
  const jobs = packageJobs({label, version, weeklyTag});
  return {
    config: `dist/nfpm-${label}.yaml`,
    manifest: template.replaceAll(`\${PACKAGE_STAGE}`, packageStage).replaceAll(`\${PACKAGE_ICON_STAGE}`, iconStage),
    env: {
      PACKAGE_STAGE: packageStage,
      PACKAGE_ICON_STAGE: iconStage,
      PACKAGE_SANDBOX_HELPER: sandboxHelper,
      PACKAGE_ARCH: arch,
      PACKAGE_VERSION: version
    },
    jobs
  };
}

function packageJobs({label, version, weeklyTag}: {label: string; version: string; weeklyTag: string | undefined}) {
  return (['deb', 'rpm'] as const).map((format) => {
    const packageVersion = format === 'rpm' && weeklyTag !== undefined ? weeklyRpmVersion(version, weeklyTag) : version;
    return {format, version: packageVersion, output: `dist/Hyper-${packageVersion}-${label}.${format}`};
  });
}
