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
  fallbackStates?: Partial<
    Record<'initial' | 'returned', Readonly<{afterOpen: 'reacquired' | 'yielded'; settled: 'reacquired' | 'yielded'}>>
  >;
  restored?: {image?: string; renderer?: 'dom' | 'webgl'; contexts?: number};
  digestCrop?: (crop: Buffer, frame: Buffer) => string;
};

export type Grid = {cols: number; rows: number};
export type AtlasWindowReference = typeof expectedGlyphs & {
  cols: number;
  rows: number;
  scale: number;
  events: AtlasEventSnapshot;
};
export type Operation = (grid: Grid) => void;
export type PollState = 'reacquired' | 'yielded';
export type PollScript = Readonly<{afterOpen: PollState; settled: PollState}>;
export type PollScripts = Readonly<Record<'initial' | 'returned', PollScript>>;
export type PollStateKey = 'afterOpen' | 'settled';
export type PollContext = Readonly<{
  events: unknown[];
  options: AtlasWindowOptions;
  fallbackStates: PollScripts;
  state: {splitNumber: number; nextStep: PollStateKey | undefined};
}>;
