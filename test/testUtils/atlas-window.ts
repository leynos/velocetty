/**
 * @file Script the split browser boundary for the atlas turnover and reference tests.
 * The reader samples the original terminal. The independently launched control
 * supplies its own fixed measurements so a wrong requested size remains detectable.
 */
import {z} from 'zod';
import type {AtlasEvidence} from '../replay/atlas-evidence';
import {expectedGlyphs} from '../replay/glyphs';
import {digest} from '../replay/digest';
import type {Probe} from '../replay/launch';
import {browserPage} from './atlas-window-page';
import {atlasWindowReader} from './atlas-window-reader';
import type {AtlasWindowOptions, AtlasWindowReference} from './atlas-window-types';

const reference: AtlasWindowReference = {
  ...expectedGlyphs,
  cols: 104,
  rows: 22,
  scale: 1.2,
  events: {changed: 0, added: 0, removed: 0, tracksRemoval: false, observable: false}
};

/** Example: atlasWindow({control:true}) supplies an independent Canvas reference with zero contexts. */
export function atlasWindow(options: AtlasWindowOptions = {}) {
  const events: unknown[] = [];
  let captureIndex = 0;
  const reports = new Map<string, unknown>();
  const evidence: AtlasEvidence = {
    report: async (name, data) => {
      reports.set(name, structuredClone(data));
    },
    trace: async () => {},
    png: async () => {}
  };
  const probe = z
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
      page: browserPage(options, events, reference),
      app: {
        evaluate: async (_: unknown, arg?: {bytes: string}) =>
          arg ? Buffer.from(options.crops?.[captureIndex++] ?? 'glyphs').toString('base64') : undefined
      },
      actual: options.control ? 'canvas' : 'webgl',
      build: {artifact: {sha256: 'matching'}}
    });
  return {
    probe,
    evidence,
    reports,
    events,
    reader: atlasWindowReader(events, options, reference),
    digestCrop: options.digestCrop ?? ((crop: Buffer) => digest(crop))
  };
}
