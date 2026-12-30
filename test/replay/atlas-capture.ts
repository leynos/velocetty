/**
 * @file Read atlas snapshots and persist their evidence through the injected adapter.
 * These functions do not paint, restore, resize or switch terminal surfaces.
 */
import type {AtlasEvidence} from './atlas-evidence';
import {cropGlyphs, snapshot, type AtlasReader, type AtlasState} from './atlas-queries';
import type {Probe} from './launch';

export type CropDigest = (crop: Buffer, frame: Buffer) => string;
type CaptureContext = Readonly<{reader: AtlasReader; evidence: AtlasEvidence}>;
type SplitCaptureContext = CaptureContext & Readonly<{app: Pick<Probe['app'], 'evaluate'>; digestCrop: CropDigest}>;

/** Example: captureAndPersist(context, 'fallback', true) saves the inactive-pane image and state. */
export async function captureAndPersist({reader, evidence}: CaptureContext, name: string, inactive = false) {
  const {png, state} = await snapshot(reader, inactive);
  await evidence.report(name, state);
  await evidence.png(name, png);
  return state;
}

export type SplitState = AtlasState & Readonly<{glyphHash: string}>;

/** Example: captureSplitAndPersist(context, 'fallback') saves the full pane and its glyph crop. */
export async function captureSplitAndPersist(
  {app, evidence, reader, digestCrop}: SplitCaptureContext,
  name: string
): Promise<SplitState> {
  const {png, state} = await snapshot(reader, true);
  await evidence.report(`${name}-raw`, state);
  await evidence.png(name, png);
  const crop = await cropGlyphs(app, png, state.cols);
  const result = {...state, glyphHash: digestCrop(crop, png)};
  await evidence.report(name, result);
  await evidence.png(`${name}-glyphs`, crop);
  return result;
}
