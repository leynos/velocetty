/**
 * @file Script the split browser boundary for the atlas turnover and reference tests.
 * The reader samples the original terminal. The independently launched control
 * supplies its own fixed measurements so a wrong requested size remains detectable.
 */
import {z} from 'zod';
import type {AtlasEvidence} from '../replay/atlas-evidence';
import type {AtlasReader} from '../replay/atlas-queries';
import {expectedGlyphs} from '../replay/glyphs';
import type {Probe} from '../replay/launch';

const inactive = '.term_fit:not(.term_active) > .term_wrapper';
const reference = {
  ...expectedGlyphs,
  cols: 104,
  rows: 22,
  scale: 1.2,
  events: {changed: 0, added: 0, removed: 0, tracksRemoval: false, observable: false}
};
type Options = {
  control?: boolean;
  renderer?: 'canvas' | 'dom' | 'webgl';
  restored?: {image?: string; renderer?: 'dom' | 'webgl'; contexts?: number};
};
type Grid = {cols: number; rows: number};
type Operation = (grid: Grid) => void;

function resize(operation: Operation, grid: Grid, events: unknown[]) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, '__baudProbe');
  const term = {resize: (cols: number, rows: number) => events.push({cols, rows})};
  Object.defineProperty(globalThis, '__baudProbe', {configurable: true, value: {term}});
  try {
    operation(grid);
  } finally {
    if (previous) Object.defineProperty(globalThis, '__baudProbe', previous);
    else Reflect.deleteProperty(globalThis, '__baudProbe');
  }
}

function rendererQueries(events: unknown[], options: Options) {
  const queue = [1, 0, 1, 0];
  return (selector: string) => {
    if (selector === inactive) {
      const count = options.renderer ? Number(options.renderer === 'webgl') : queue.shift();
      if (count === undefined) throw new Error('Unexpected fallback poll');
      events.push(count ? 'reacquired' : 'yielded');
      return count;
    }
    if (selector === '.term_wrapper' || selector === '.term_active .term_wrapper') return Number(!options.control);
    events.push(selector);
    return;
  };
}

function browserPage(options: Options, events: unknown[]) {
  const query = rendererQueries(events, options);
  let split = false;
  const count = (selector: string) => {
    if (selector === `${inactive} .xterm-rows`) return Number(options.renderer === 'dom');
    if (selector === '.term_wrapper .xterm-screen:visible') return 2;
    if (selector === '.term_wrapper') return 1;
    throw new Error(`Unexpected locator ${selector}`);
  };
  return {
    keyboard: {
      press: async (key: string) => {
        split = key === 'Control+Shift+E';
        events.push(key);
      }
    },
    locator: (selector: string) => ({
      count: async () => count(selector),
      first: () => ({evaluate: async () => {}}),
      locator: () => ({screenshot: async () => Buffer.from('reference')})
    }),
    evaluateHandle: async () => ({evaluate: async () => {}, dispose: async () => {}}),
    evaluate: async (operation: Operation, input?: string | Grid | {lengths: number[]}) => {
      if (input === undefined) return {active: !split};
      const selector = z.string().safeParse(input);
      if (selector.success) return query(selector.data);
      if (z.object({lengths: z.array(z.number())}).safeParse(input).success) return reference;
      return resize(operation, z.object({cols: z.number(), rows: z.number()}).parse(input), events);
    }
  };
}

function atlasReader(events: unknown[], {restored}: Options): AtlasReader {
  let returned = false;
  let active: Required<NonNullable<Options['restored']>> = {
    image: 'original',
    renderer: 'webgl',
    contexts: 1
  };
  return {
    state: async () => reference,
    image: async (inactive) => {
      if (inactive) {
        events.push('capture');
        return Buffer.from('fallback');
      }
      if (returned) active = {...active, ...restored};
      events.push(returned ? 'restored' : 'before');
      returned = true;
      return Buffer.from(active.image);
    },
    renderer: async (inactive) => (inactive ? 'canvas' : active.renderer),
    contexts: async () => active.contexts
  };
}

/** Example: atlasWindow({control:true}) supplies an independent Canvas reference with zero contexts. */
export function atlasWindow(options: Options = {}) {
  const events: unknown[] = [];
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
      page: browserPage(options, events),
      app: {
        evaluate: async (_: unknown, arg?: {bytes: string}) =>
          arg ? Buffer.from('glyphs').toString('base64') : undefined
      },
      actual: options.control ? 'canvas' : 'webgl',
      build: {artifact: {sha256: 'matching'}}
    });
  return {probe, evidence, reports, events, reader: atlasReader(events, options)};
}
