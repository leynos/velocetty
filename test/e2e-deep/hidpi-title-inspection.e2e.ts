/** @file Verify archive inspection against the independent 200% title calibration. */
import {copyFile, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {expect, test} from 'playwright/test';
import {calibrateTitle} from '../replay/hidpi/chrome-raster';
import {digest} from '../replay/hidpi/raster';
import {withControlImages} from '../replay/hidpi/qualification/control-audit';
import {inspectChrome} from '../replay/hidpi/qualification/inspect';
import {chrome} from '../replay/hidpi/qualification/observation';
import {auditTitle} from '../replay/hidpi/qualification/title-audit';

const evidence = path.resolve('docs/evidence/hidpi-chrome');
const display = {
  packaged: true,
  versions: {electron: '45.2.1', chromium: 'fixture'},
  backend: 'x11',
  scaleFactor: 2,
  contentSize: [900, 600],
  zoom: 1.2,
  gpu: {gpu_compositing: 'disabled'},
  x11: true,
  wayland: {attached: false}
};

// Build an internally consistent report even for the enlarged crop. Only the
// independently loaded calibration can distinguish the two archives.
async function stageTitle(folder: string, source: string) {
  const png = await readFile(path.join(evidence, source));
  await writeFile(path.join(folder, 'title.png'), png);
  await withControlImages(folder, async (load) => {
    const crop = await load('title.png');
    const calibration = calibrateTitle([crop, crop, crop]);
    const title = {
      physical: {width: 1800, height: 1200},
      fixture: '199e617fa834a9ef2bc75e04fac656cb70cc1446fc8740ac2a7a5e4324f056f5',
      sha256: digest(png),
      edges: calibration.edges,
      tolerance: calibration.tolerance,
      blur: calibration.compare(await load('blurred-title.png')),
      enlarged: null
    };

    const report = chrome.parse({window: display, setup: 'rpc', title});
    await auditTitle(load, report.title, crop);
    await writeFile(path.join(folder, 'report.json'), JSON.stringify(report));
  });
}

test('inspection rejects a self-consistent title archive that differs from its pinned reference', async () => {
  const info = test.info();
  await copyFile(path.join(evidence, 'blurred-title.png'), info.outputPath('blurred-title.png'));
  await stageTitle(info.outputDir, 'title.png');
  const accepted = await inspectChrome(info.outputDir, 200);
  expect(accepted.scale).toBe(2);
  await stageTitle(info.outputDir, 'enlarged-title.png');
  await expect(inspectChrome(info.outputDir, 200)).rejects.toThrow('Frame differs from pinned title');
});
