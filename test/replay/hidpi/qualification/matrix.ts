/** @file Enumerate native display trials and apply the paired idle-host thresholds from #318. */
import {z} from 'zod';

export const platforms = ['linux-wayland', 'linux-x11', 'wslg', 'windows', 'macos'] as const;
export const percentages = [100, 125, 150, 175, 200, 250] as const;
export const renderers = ['dom', 'webgl'] as const;
const target = z.strictObject({
  platform: z.enum(platforms),
  percent: z.literal(percentages),
  renderer: z.enum(renderers)
});

export type Target = z.infer<typeof target>;
const location = z.string().trim().min(1);
const offset = z.number().int().nonnegative();
export const crop = z.strictObject({
  appX: offset,
  appY: offset,
  hostX: offset,
  hostY: offset,
  width: z.number().int().positive(),
  height: z.number().int().positive()
});
const digest = z.string().regex(/^[a-f0-9]{64}$/);

export const trial = target.extend({
  status: z.literal('recorded'),
  terminal: location,
  chrome: location.optional(),
  hostCrop: crop.optional(),
  display: z.enum(['native', 'virtual', 'forced']),
  gpu: z.enum(['hardware', 'software', 'unknown']),
  hardware: location,
  bundle: digest,
  version: z.string().regex(/^\d+\.\d+\.\d+$/)
});
export type Trial = z.infer<typeof trial>;
const unavailable = target.extend({status: z.literal('unsupported'), reason: location});
const pending = target.extend({status: z.literal('untested')});

const p95 = z.number().positive();
const metrics = z.strictObject({parserMs: p95, frameMs: p95, restoreMs: p95, workingSetMiB: p95});
const pair = z.strictObject({baseline: metrics, candidate: metrics});
const performance = z.strictObject({idle: z.literal(true), pairs: z.array(pair).length(3)});
const workload = z.strictObject({folder: location, bundle: digest, performance: performance.optional()});

export const manifest = z.strictObject({
  rows: z.array(z.discriminatedUnion('status', [trial, unavailable, pending])),
  fourPane: workload.optional()
});
export type Manifest = z.infer<typeof manifest>;

/** Example: key({platform: 'wslg', percent: 200, renderer: 'dom'}) returns wslg/200/dom. */
export const key = ({platform, percent, renderer}: Target) => [platform, percent, renderer].join('/');

/** Example: checklist() includes 60 untested cases even on a single-screen machine. */
export function checklist() {
  return platforms.flatMap((platform) =>
    percentages.flatMap((percent) =>
      renderers.map((renderer) => ({platform, percent, renderer, status: 'untested' as const}))
    )
  );
}

/** Example: expand([]) leaves every target untested. Duplicate evidence must be disambiguated first. */
export function expand(rows: Manifest['rows']) {
  const indexed = new Map(rows.map((row) => [key(row), row]));
  if (indexed.size !== rows.length) throw new Error('Duplicate platform, scale and renderer');
  return checklist().map((item) => indexed.get(key(item)) ?? item);
}

const median = (samples: number[]) => samples.toSorted((a, b) => a - b)[1];

/** Example: a median restore p95 of 121 ms versus 100 ms fails the strictly greater than 20% rule. */
export function regressions({pairs}: z.infer<typeof performance>) {
  const fields = ['parserMs', 'frameMs', 'restoreMs', 'workingSetMiB'] as const;

  return fields.filter((field) => {
    const previous = median(pairs.map((run) => run.baseline[field]));
    const next = median(pairs.map((run) => run.candidate[field]));
    return next > previous * 1.2;
  });
}

/** Example: packagePresent(input) detects workload evidence from an unrelated bundle. */
export function packagePresent({rows, fourPane}: Manifest) {
  if (!fourPane) return true;
  return rows.some((row) => row.status === 'recorded' && row.bundle === fourPane.bundle);
}
