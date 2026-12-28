/** @file Check package metadata and desktop integration independently of the host distribution. */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';

const manifest = Bun.YAML.parse(readFileSync('build/linux/nfpm.yaml', 'utf8'));

test('installs the staged tree, CLI link, desktop entry and Linux icon sizes', () => {
  const icons = [16, 32, 48, 64, 96, 128, 256, 512, 1024].map((size) =>
    expect.objectContaining({dst: `/usr/share/icons/hicolor/${size}x${size}/apps/hyper.png`})
  );
  expect(manifest).toMatchObject({
    name: 'hyper',
    arch: `\${PACKAGE_ARCH}`,
    version: `\${PACKAGE_VERSION}`,
    contents: expect.arrayContaining([
      {src: `\${PACKAGE_STAGE}/`, dst: '/opt/Hyper', type: 'tree'},
      {src: '/opt/Hyper/resources/bin/hyper', dst: '/usr/bin/hyper', type: 'symlink'},
      {src: 'build/linux/velocetty.desktop', dst: '/usr/share/applications/hyper.desktop'},
      ...icons
    ])
  });
  const desktop = readFileSync('build/linux/velocetty.desktop', 'utf8');
  expect(desktop).toContain('MimeType=x-scheme-handler/ssh;');
  expect(desktop).toContain('Exec=/opt/Hyper/hyper %U');
});

test('retains distribution-specific runtime dependencies', () => {
  expect(manifest).toMatchObject({
    overrides: {
      rpm: {
        depends: [
          'gtk3',
          'libnotify',
          'nss',
          'libXScrnSaver',
          'libXtst',
          'xdg-utils',
          'at-spi2-core',
          'libuuid',
          'alsa-lib',
          'mesa-libgbm'
        ]
      },
      deb: {
        depends: [
          'libgtk-3-0',
          'libnotify4',
          'libnss3',
          'libxss1',
          'libxtst6',
          'xdg-utils',
          'libatspi2.0-0',
          'libuuid1',
          'libasound2',
          'libgbm1'
        ]
      }
    }
  });
});
