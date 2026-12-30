/** @file Keep renderer diagnostics bounded and independent of untrusted payloads. */
import type {IpcCommands} from '@shared/types/common';
import {z} from 'zod';

type Channel =
  | keyof IpcCommands
  | 'window:bootstrap'
  | 'window:bell'
  | 'window:inspectOpenPath'
  | 'window:openPermittedPath'
  | 'window:event';
type Category =
  | 'unregistered-document'
  | 'invalid-arguments'
  | 'unknown-profile'
  | 'directory-not-granted'
  | 'pty-creation-failed'
  | 'invalid-event'
  | 'missing'
  | 'denied'
  | 'unavailable'
  | 'ENOENT'
  | 'EACCES'
  | 'EPERM';
export type RendererWarning = (channel: Channel, category: Category, senderId?: number) => void;

/** Example: a missing file reports ENOENT without disclosing the path. */
export function fileErrorCategory(error: unknown) {
  const result = z.object({code: z.enum(['ENOENT', 'EACCES', 'EPERM'])}).safeParse(error);
  return result.success ? result.data.code : 'unavailable';
}

/** Example: two rejected requests from different senders share a channel and category counter. */
export function createRendererWarnings(
  log: (channel: Channel, category: Category, senderId: number | undefined, count: number) => void,
  now: () => number = Date.now
) {
  const counts = new Map<string, number>();
  const lastLogged = new Map<string, number>();
  const warn: RendererWarning = (channel, category, senderId) => {
    const key = `${channel}:${category}`;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    const time = now();
    const previous = lastLogged.get(key);
    if (previous === undefined || time - previous >= 60_000) {
      lastLogged.set(key, time);
      log(channel, category, senderId, count);
    }
  };
  return {warn, snapshot: () => new Map(counts)};
}

export const {warn: warnRenderer} = createRendererWarnings((channel, category, senderId, count) =>
  console.warn('[renderer-request]', {channel, category, senderId, count})
);

/** Example: retain a numeric identifier even if the sender closes during a file read. */
export function windowWarning(senderId: number, warn: RendererWarning = warnRenderer): RendererWarning {
  return (channel, category) => warn(channel, category, senderId);
}
