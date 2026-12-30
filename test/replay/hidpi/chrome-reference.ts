/** @file Pin the reviewed Linux DejaVu Sans title crops independently of the build under test. */
import {readFile} from 'node:fs/promises';
import {z} from 'zod';
import {digest} from './raster';

const references = new Map([
  [1, {file: 'title-100.png', sha256: '2876dbf56562a8fdfbf0a73343d330c714b4e2210d5137f7ba6a87fdf6b5d658'}],
  [1.25, {file: 'title-125.png', sha256: 'abfa78613f67ca3e762682abe20e8481f76daa4531138673aebf9ad6600f7846'}],
  [1.5, {file: 'title-150.png', sha256: 'cc8a5460d642a4bd5e8088e8bfa3c8083bfb3afc6c852b164a7bd6e5cf5f2781'}],
  [1.75, {file: 'title-175.png', sha256: 'cc0013a4c25399d3bd956e9e3181fa13ffa73e0ecd155638a999d60c93e80d88'}],
  [2, {file: 'title.png', sha256: 'bec49b4fc9f0c4099b9aac1f2247c8af00c93f0257ab4c89e39ff58941383555'}],
  [2.5, {file: 'title-250.png', sha256: '4ed7772feaa64a44bbb31d35c6bad55c7acffea068eb06549bc10b03de894256'}]
]);
const fixture = z.object({
  electron: z.literal('45.2.1'),
  zoom: z.literal(1.2),
  fixtureId: z.literal('199e617fa834a9ef2bc75e04fac656cb70cc1446fc8740ac2a7a5e4324f056f5')
});

/** Example: loadTitleReference(1.25, setup) verifies the independent 125% PNG before decoding. */
export async function loadTitleReference(
  scale: number,
  setup: {electron: string; zoom: number; fixtureId: string},
  readPng: (file: URL) => Promise<Buffer<ArrayBuffer>> = readFile
) {
  fixture.parse(setup);
  const reference = references.get(scale);
  if (!reference) throw new Error('No calibrated title reference for this display scale');
  const png = await readPng(new URL(`../../../docs/evidence/hidpi-chrome/${reference.file}`, import.meta.url));
  if (digest(png) !== reference.sha256) throw new Error('Changed title reference');
  return png;
}
