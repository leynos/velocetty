/**
 * @file Script the split browser boundary for the atlas turnover and reference tests.
 * The reader samples the original terminal. The independently launched control
 * supplies its own fixed measurements so a wrong requested size remains detectable.
 */
import {installAtlasGlobals} from './atlas-globals';
import {z} from 'zod';
import type {AtlasEvidence} from '../replay/atlas-evidence';
import type {AtlasReader} from '../replay/atlas-queries';
import {expectedGlyphs} from '../replay/glyphs';
import {digest} from '../replay/digest';
import type {CropDigest} from '../replay/atlas-trial';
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
  crops?: string[];
  control?: boolean;
  renderer?: 'canvas' | 'dom' | 'webgl';
  fallbackStates?: Partial<
    Record<'initial' | 'returned', Readonly<{afterOpen: 'reacquired' | 'yielded'; settled: 'reacquired' | 'yielded'}>>
  >;
  restored?: {image?: string; renderer?: 'dom' | 'webgl'; contexts?: number};
  digestCrop?: CropDigest;
};
type Grid = {cols: number; rows: number};
type Operation = (grid: Grid) => void;
type PollState = 'reacquired' | 'yielded';
type PollScript = Readonly<{afterOpen: PollState; settled: PollState}>;
type PollScripts = Readonly<Record<'initial' | 'returned', PollScript>>;
type PollStateKey = 'afterOpen' | 'settled';
type PollContext = Readonly<{
  events: unknown[];
  options: Options;
  fallbackStates: PollScripts;
  state: {splitNumber: number; nextStep: PollStateKey | undefined};
}>;

function resize(operation: Operation, grid: Grid, events: unknown[]) {
  const term = {resize: (cols: number, rows: number) => events.push({cols, rows})};
  const restore = installAtlasGlobals(term);
  try {
    operation(grid);
  } finally {
    restore();
  }
}

function readInactiveRenderer({events, options, fallbackStates, state}: PollContext) {
  if (options.renderer) {
    const rendererState = options.renderer === 'webgl' ? 'reacquired' : 'yielded';
    events.push(rendererState);
    return Number(options.renderer === 'webgl');
  }
  if (!state.nextStep) throw new Error('Unexpected fallback poll after the scripted states were consumed');
  const split = state.splitNumber === 1 ? 'initial' : 'returned';
  const rendererState = fallbackStates[split][state.nextStep];
  state.nextStep = state.nextStep === 'afterOpen' ? 'settled' : undefined;
  events.push(rendererState);
  return Number(rendererState === 'reacquired');
}

function rendererQuery(selector: string, context: PollContext) {
  if (selector === inactive) return readInactiveRenderer(context);
  if (selector === '.term_wrapper' || selector === '.term_active .term_wrapper')
    return Number(!context.options.control);
  context.events.push(selector);
  return;
}

function rendererQueries(events: unknown[], options: Options) {
  const defaults: PollScripts = {
    initial: {afterOpen: 'reacquired', settled: 'yielded'},
    returned: {afterOpen: 'reacquired', settled: 'yielded'}
  };
  const context: PollContext = {
    events,
    options,
    state: {splitNumber: 0, nextStep: undefined},
    fallbackStates: {
      initial: options.fallbackStates?.initial ?? defaults.initial,
      returned: options.fallbackStates?.returned ?? defaults.returned
    }
  };
  const query = (selector: string) => rendererQuery(selector, context);
  return Object.assign(query, {
    startSplit() {
      context.state.splitNumber += 1;
      context.state.nextStep = 'afterOpen';
    }
  });
}

function locatorCount(options: Options, selector: string) {
  switch (selector) {
    case `${inactive} .xterm-rows`: {
      return Number(options.renderer === 'dom');
    }
    case '.term_wrapper .xterm-screen:visible': {
      return 2;
    }
    case '.term_wrapper': {
      return 1;
    }
    default: {
      throw new Error(`Unexpected locator ${selector}`);
    }
  }
}

function browserPage(options: Options, events: unknown[]) {
  const query = rendererQueries(events, options);
  let split = false;
  return {
    keyboard: {
      press: async (key: string) => {
        split = key === 'Control+Shift+E';
        if (split) query.startSplit();
        events.push(key);
      }
    },
    locator: (selector: string) => ({
      count: async () => locatorCount(options, selector),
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
      page: browserPage(options, events),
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
    reader: atlasReader(events, options),
    digestCrop: options.digestCrop ?? ((crop: Buffer) => digest(crop))
  };
}
