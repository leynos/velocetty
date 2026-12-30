/** @file Define the page-owned terminal registry and its temporary telemetry fields. */
import type {Terminal} from '@xterm/xterm';

export type Meter = {
  peakIdleMs: number;
  pendingParserBytes: number;
  peakParserBytes: number;
  bytesSubmitted: number;
  callbackMs: number[];
};
export type PageMeter = Meter & {
  dispose: () => void;
  frame?: number;
  epoch: number;
  readyAt: number;
  lastWriteMs: number;
  frames: number[];
};

type MeasuredTerminal = Terminal & {__fourPaneMeter?: PageMeter};
export type Mounted = {term?: MeasuredTerminal; props?: {uid?: string}; webglAddon?: object; canvasAddon?: object};

type PaneReaders = {
  mount: (host: Element) => {view: Mounted; term: MeasuredTerminal};
  registry: {generation: (view: Mounted) => number; register: (view: Mounted) => void};
};

declare global {
  var fourPaneMount: PaneReaders['mount'];
  var fourPaneRegistry: PaneReaders['registry'];
}
