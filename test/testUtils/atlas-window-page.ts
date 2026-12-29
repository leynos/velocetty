/**
 * @file Script Playwright page controls for atlas turnover and reference tests.
 * atlas-window.ts supplies the recorded state while this module models pane events.
 */
import {z} from 'zod';
import {installAtlasGlobals} from './atlas-globals';
import type {
  AtlasWindowOptions,
  AtlasWindowReference,
  Grid,
  Operation,
  PollContext,
  PollScripts
} from './atlas-window-types';

const inactive = '.term_fit:not(.term_active) > .term_wrapper';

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

function rendererQueries(events: unknown[], options: AtlasWindowOptions) {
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

function locatorCount(options: AtlasWindowOptions, selector: string) {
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

export function browserPage(options: AtlasWindowOptions, events: unknown[], reference: AtlasWindowReference) {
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
      if (input === undefined) return !split;
      const selector = z.string().safeParse(input);
      if (selector.success) return query(selector.data);
      if (z.object({lengths: z.array(z.number())}).safeParse(input).success) return reference;
      return resize(operation, z.object({cols: z.number(), rows: z.number()}).parse(input), events);
    }
  };
}
