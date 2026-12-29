/**
 * @file Share the scripted window options and polling state between browser fakes.
 * The atlas-window modules keep their browser, reader and fixture responsibilities separate.
 */
import type {expectedGlyphs} from '../replay/glyphs';
import type {AtlasEventSnapshot} from '../replay/atlas-observer';

export type AtlasWindowOptions = {
  crops?: string[];
  control?: boolean;
  renderer?: 'canvas' | 'dom' | 'webgl';
  restored?: {image?: string; renderer?: 'dom' | 'webgl'; contexts?: number};
  digestCrop?: (crop: Buffer, frame: Buffer) => string;
};

export type AtlasWindowState = Readonly<{
  image: string;
  renderer: 'canvas' | 'dom' | 'webgl';
  contexts: number;
}>;
export type Grid = Readonly<{cols: number; rows: number}>;
export type AtlasWindowReference = typeof expectedGlyphs & {
  cols: number;
  rows: number;
  scale: number;
  events: AtlasEventSnapshot;
};
