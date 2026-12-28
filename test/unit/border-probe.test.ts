/** @file Check the delayed-wrap probe handle owns resize restoration. */
import {expect, test} from 'bun:test';
import type {Page} from 'playwright';
import type {Probe} from '../replay/probe-lifecycle';
import {openBorderProbe, type BorderPageProbe} from '../replay/border-probe';
import type {BorderTrial} from '../replay/border-trace';

type ProbeState = Readonly<{
  events: string[];
  originalResize: Probe['term']['resize'];
  term: Probe['term'];
  writes: Probe['writes'];
}>;

function pageForProbe(events: string[]): Page {
  const page = {
    evaluateHandle: async (open: (trial: BorderTrial) => BorderPageProbe, trial: BorderTrial) => {
      const probe = open(trial);
      return {
        evaluate: async <Result, Argument>(
          operation: (probe: BorderPageProbe, argument: Argument) => Result | Promise<Result>,
          argument: Argument
        ) => operation(probe, argument),
        dispose: async () => {
          events.push('dispose');
        }
      };
    }
  };
  // SAFETY: The probe wrapper uses only evaluateHandle and its handle's evaluate/dispose methods.
  return page as Page;
}

function createProbeState(): ProbeState {
  const events: string[] = [];
  const originalResize: Probe['term']['resize'] = (cols, rows) => events.push(`resize:${cols}x${rows}`);
  const active = {
    baseY: 0,
    cursorX: 3,
    cursorY: 0,
    getLine: (index: number) => ({
      isWrapped: index === 0,
      translateToString: () => (index === 0 ? 'M   ' : 'X   ')
    })
  };
  // SAFETY: The fixture exercises only the xterm members that border-probe reads or calls.
  const term = Object.assign({} as Probe['term'], {
    resize: originalResize,
    reset: () => events.push('reset'),
    write: (input: string, callback?: () => void) => {
      events.push(`write:${input}`);
      callback?.();
    },
    buffer: {active},
    modes: {wraparoundMode: true}
  });
  const writes: Probe['writes'] = [{data: 'stale', lag: 0}];
  const probe: Probe = {term, inject: term.write.bind(term), writes, frames: [], uninstall: () => {}};
  Object.defineProperty(globalThis, '__baudProbe', {value: probe, configurable: true});
  return {events, originalResize, term, writes};
}

async function withProbe<T>(run: (state: ProbeState) => Promise<T>): Promise<T> {
  const previous = Object.getOwnPropertyDescriptor(globalThis, '__baudProbe');
  const state = createProbeState();
  try {
    return await run(state);
  } finally {
    if (previous) Object.defineProperty(globalThis, '__baudProbe', previous);
    else Reflect.deleteProperty(globalThis, '__baudProbe');
  }
}

test('opens one handle, writes a step, and restores resize exactly once on close', async () => {
  await withProbe(async ({events, originalResize, term, writes}) => {
    const page = pageForProbe(events);
    const trial = {cols: 4, rows: 2, region: false, wrap: true, action: 'print'} as const;
    const probe = await openBorderProbe(page, trial);

    expect(events).toEqual(['resize:4x2', 'reset']);
    expect(term.resize).not.toBe(originalResize);
    expect(writes).toEqual([]);
    term.resize(9, 9);
    expect(events).toEqual(['resize:4x2', 'reset']);

    const observation = await probe.step('M');
    expect(observation).toEqual({
      x: 3,
      y: 0,
      wrapped: true,
      wraparoundMode: true,
      base: 0,
      marker: 0,
      guards: [],
      viewport: ['M   ', 'X   '],
      scrollback: []
    });
    expect(events).toEqual(['resize:4x2', 'reset', 'write:M']);

    await probe.close();
    expect(term.resize).toBe(originalResize);
    await expect(probe.step('X')).rejects.toThrow('Cannot write to a closed delayed-wrap probe');
    term.resize(8, 6);
    await probe.close();

    expect(events).toEqual(['resize:4x2', 'reset', 'write:M', 'dispose', 'resize:8x6']);
  });
});
