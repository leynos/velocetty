/** @file Consume the four-pane runner's existing event and sample files without printing terminal content. */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';

const cap = z.number().int().min(0).max(2);
const pane = z.object({lines: z.array(z.string())});
const state = z.array(pane).length(4);
const measurement = z.object({contexts: cap, state});
const checkpoint = measurement.extend({label: z.string(), hashes: z.array(z.string().length(64)).length(4)});
const timing = z.object({count: z.number().int().positive(), p95: z.number().nonnegative()});
const summary = z.object({
  duration: z.number().min(1_800_000),
  inputToTwoFrames: timing,
  restores: timing,
  final: measurement
});
const transition = z.object({
  minimized: z.literal(true),
  restored: z.number().nonnegative(),
  divider: z.object({before: z.string(), after: z.string()}).refine(({before, after}) => before !== after)
});
const sample = measurement.extend({
  step: z.number().int(),
  elapsed: z.number().nonnegative(),
  transition: transition.nullable()
});
const eventRecord = z.record(z.string(), z.unknown());
const capture = z.object({backend: z.string(), events: z.array(eventRecord)});

function requireSentinels(events: z.infer<typeof capture>['events'], label: string) {
  const record = checkpoint.parse(events.find((event) => event.label === label));
  record.state.forEach(({lines}, index) => {
    if (!lines.includes(`PANE-${index}-OK`)) throw new Error('Missing pane sentinel');
  });
}

function verifyEvents(events: z.infer<typeof capture>['events']) {
  if (events.at(-1)?.complete !== true || events.some((event) => 'failure' in event)) throw new Error('Incomplete run');
  requireSentinels(events, 'initial');
  requireSentinels(events, 'restored');
  const record = summary.parse(events.find((event) => 'duration' in event));
  z.array(z.literal(true))
    .length(4)
    .parse(events.find((event) => 'recovered' in event)?.recovered);
  return record;
}

/** Example: fourPane(folder) rejects a smoke run, incomplete recovery or an over-cap sample. */
export async function fourPane(folder: string) {
  const raw = await readFile(path.join(folder, 'events.json'), 'utf8');
  const {backend, events} = capture.parse(JSON.parse(raw));
  const record = verifyEvents(events);
  const content = await readFile(path.join(folder, 'samples.jsonl'), 'utf8');
  const samples = content
    .trim()
    .split('\n')
    .map((line) => sample.parse(JSON.parse(line)));
  const transitions = samples.filter((item) => item.transition !== null).length;
  if (samples.length !== record.inputToTwoFrames.count || transitions !== record.restores.count)
    throw new Error('Sample count mismatch');
  const maxGapMs = verifySchedule(samples, record.duration);
  return {
    backend,
    maxGapMs,
    durationMs: record.duration,
    samples: samples.length,
    transitions,
    contexts: Math.max(...samples.map((item) => item.contexts)),
    inputProxyP95: record.inputToTwoFrames.p95
  };
}

function verifySchedule(samples: z.infer<typeof sample>[], duration: number) {
  if (samples[0].elapsed > 10_000) throw new Error('Missing initial sample');
  let last = -1;
  let maxGapMs = 0;
  for (const [index, item] of samples.entries()) {
    maxGapMs = Math.max(maxGapMs, item.elapsed - Math.max(0, last));
    if (item.step !== index || item.elapsed <= last || item.elapsed > duration) throw new Error('Broken timeline');
    if ((item.transition !== null) !== (index % 6 === 0)) throw new Error('Missing interaction');
    last = item.elapsed;
  }
  if (duration - last > 30_000) throw new Error('Missing final sampling interval');
  return maxGapMs;
}

/** Example: checkWorkload(null,null) holds both stress and performance evidence. */
export function checkWorkload(stress: Awaited<ReturnType<typeof fourPane>> | null, comparison: string[] | null) {
  const holds: string[] = [];
  if (stress) {
    if (stress.contexts === 0) holds.push('No live WebGL contexts sampled');
    if (stress.maxGapMs > 30_000) holds.push('Sampling gap exceeded three intervals');
  } else holds.push('Four-pane evidence missing');
  if (!comparison) holds.push('Three paired idle performance runs missing');
  else if (comparison.length > 0) holds.push('Performance threshold exceeded');
  return holds;
}
