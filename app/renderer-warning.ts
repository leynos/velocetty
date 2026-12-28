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

/** Example: warnRenderer('window:event', 'invalid-event') reports a closed category. */
export const warnRenderer: RendererWarning = (channel, category, senderId) =>
  console.warn('[renderer-request]', {channel, category, senderId});

/** Example: retain a numeric identifier even if the sender closes during a file read. */
export function windowWarning(senderId: number, warn: RendererWarning = warnRenderer): RendererWarning {
  return (channel, category) => warn(channel, category, senderId);
}
