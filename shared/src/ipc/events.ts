/** @file Renderer events. Edit shared/src/ipc/events.ts and run bun bin/sync-shared-schema.mjs. */
import {z} from 'zod';
import type {MainEvents} from '@shared/types/common';

const id = z.string().min(1).max(1024);
const count = z.number().int().nonnegative();
const dimension = z.number().int().positive().max(4096);
const none = z.undefined();
const session = z.strictObject({uid: id});
const timing = z.strictObject({
  sampleCount: count,
  totalMs: z.number().nonnegative(),
  maxMs: z.number().nonnegative(),
  lastMs: z.number().nonnegative()
});
const runtimeMetrics = z.strictObject({
  inputKeydownToSend: timing,
  frameTiming: timing.extend({longFrameCount: count, longFrameThresholdMs: z.number().nonnegative()}),
  reportIntervalMs: z.number().nonnegative(),
  updatedAtMs: z.number().nonnegative()
});
const events = {
  close: none,
  maximize: none,
  minimize: none,
  unmaximize: none,
  'quit and install': none,
  init: z.null().optional(),
  command: id,
  data: z.strictObject({
    uid: id.nullable(),
    data: z.string(),
    escaped: z.union([z.boolean(), z.literal('executable')]).optional(),
    inputSentAtMs: z.number().optional()
  }),
  exit: session,
  'open external': z.strictObject({url: z.url({protocol: /^https?$/})}),
  'open context menu': z.string(),
  'open hamburger menu': z.strictObject({x: z.number(), y: z.number()}),
  'session output ack': session.extend({bytes: count}),
  'session output restore': session.extend({token: count}),
  resize: session.extend({cols: dimension, rows: dimension}),
  'info renderer': session.extend({
    type: z.enum(['DOM', 'WebGL', 'Canvas']),
    reason: z.enum(['context-loss', 'pool-evicted', 'webgl-init-failed']).optional(),
    runtimeMetrics: runtimeMetrics.optional()
  }),
  'ensure session': none,
  new: z.strictObject({
    requestId: z.uuid().optional(),
    profile: id.optional(),
    activeUid: id.nullable().optional(),
    isNewGroup: z.boolean().optional(),
    cwd: z
      .string()
      .min(1)
      .max(4096)
      .refine((value) => !value.includes('\0'))
      .optional(),
    rows: dimension.optional(),
    cols: dimension.optional(),
    splitDirection: z.enum(['HORIZONTAL', 'VERTICAL']).optional()
  })
} satisfies Record<keyof MainEvents, z.ZodType>;

/** Example: reject arbitrary process arguments on renderer-originated session creation. */
export function validEvent(ev: keyof MainEvents, payload: unknown) {
  return Object.hasOwn(events, ev) && events[ev].safeParse(payload).success;
}
