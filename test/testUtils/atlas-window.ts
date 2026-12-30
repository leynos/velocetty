/** @file Compose purpose-shaped atlas test fakes and in-memory evidence. */
import {z} from 'zod';
import type {AtlasEvidence} from '../replay/atlas-evidence';
import {defaultReferencePorts, type ReferencePorts} from '../replay/atlas-reference';
import type {CropDigest} from '../replay/atlas-capture';
import {
  defaultCyclePorts,
  defaultTurnoverPorts,
  type AtlasTrialContext,
  type CyclePorts,
  type TrialProbe,
  type TurnoverPorts
} from '../replay/atlas-trial';
import {digest} from '../replay/digest';
import {expectedGlyphs} from '../replay/glyphs';
import type {Probe} from '../replay/launch';
import {createAtlasPaneFake, createAtlasRendererFake, createAtlasTerminalFake} from './atlas-window-ports';
import {atlasWindowReader} from './atlas-window-reader';
import type {AtlasWindowOptions, AtlasWindowReference} from './atlas-window-types';

const reference: AtlasWindowReference = {
  ...expectedGlyphs,
  cols: 104,
  rows: 22,
  scale: 1.2,
  events: {changed: 0, added: 0, removed: 0, tracksRemoval: false, observable: false}
};

function createEvidence(reports: Map<string, unknown>): AtlasEvidence {
  return {
    report: async (name, data) => {
      reports.set(name, structuredClone(data));
    },
    trace: async () => {},
    png: async () => {}
  };
}

function createProbe(options: AtlasWindowOptions): Probe {
  let captureIndex = 0;
  const page = {
    evaluate: async () => {
      throw new Error('Atlas window tests must inject terminal and renderer ports');
    },
    locator: () => {
      throw new Error('Atlas window tests must inject pane and renderer ports');
    }
  };
  return z
    .custom<Probe>(
      (value) =>
        z
          .object({
            page: z.object({evaluate: z.function(), locator: z.function()}),
            app: z.object({evaluate: z.function()})
          })
          .safeParse(value).success
    )
    .parse({
      page,
      app: {
        evaluate: async (_: unknown, arg?: {bytes: string}) =>
          arg ? Buffer.from(options.crops?.[captureIndex++] ?? 'glyphs').toString('base64') : undefined
      },
      actual: options.control ? 'canvas' : 'webgl',
      build: {artifact: {sha256: 'matching'}}
    });
}

function createReferencePorts({
  reader,
  digestCrop,
  pane,
  terminal
}: Readonly<{
  reader: ReturnType<typeof atlasWindowReader>;
  digestCrop: CropDigest;
  pane: ReturnType<typeof createAtlasPaneFake>;
  terminal: ReturnType<typeof createAtlasTerminalFake>;
}>): ReferencePorts {
  const observeReference: ReferencePorts['observe'] = async <Value>(
    currentProbe: TrialProbe,
    currentEvidence: AtlasEvidence,
    work: (trial: AtlasTrialContext) => Promise<Value>,
    requestedDigest?: CropDigest
  ) => work({probe: currentProbe, evidence: currentEvidence, reader, digestCrop: requestedDigest ?? digestCrop});
  return {
    ...defaultReferencePorts,
    prepareWindowForMeasurement: async () => {},
    observe: observeReference,
    openSplit: pane.openSplit,
    matchGrid: terminal.matchGrid,
    paint: terminal.paint
  };
}

/** Example: atlasWindow({control:true}) supplies an independent Canvas reference with zero contexts. */
export function atlasWindow(options: AtlasWindowOptions = {}) {
  const events: unknown[] = [];
  const reports = new Map<string, unknown>();
  const evidence = createEvidence(reports);
  const probe = createProbe(options);
  const reader = atlasWindowReader(events, options, reference);
  const digestCrop: CropDigest = options.digestCrop ?? ((crop) => digest(crop));
  const terminal = createAtlasTerminalFake(events);
  const pane = createAtlasPaneFake(events);
  const renderer = createAtlasRendererFake(options, events);
  const cyclePorts: CyclePorts = {
    ...defaultCyclePorts,
    paint: terminal.paint,
    clearAtlas: terminal.clearAtlas
  };
  const turnoverPorts: TurnoverPorts = {
    ...defaultTurnoverPorts,
    paint: terminal.paint,
    obscure: pane.obscure,
    waitForRendererFallback: renderer.waitForFallback
  };
  return {
    probe,
    evidence,
    reports,
    events,
    reader,
    digestCrop,
    cyclePorts,
    turnoverPorts,
    referencePorts: createReferencePorts({reader, digestCrop, pane, terminal}),
    inactiveRendererPorts: renderer.inactive
  };
}
