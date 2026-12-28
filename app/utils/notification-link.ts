/** @file Preserve notification text when an optional web link is unusable. */
import {z} from 'zod';

const webUrl = z.url({protocol: /^https?$/});

/** Example: notificationLink.parse('ssh://example.org') returns null. */
export const notificationLink = z.preprocess((value) => webUrl.safeParse(value).data ?? null, z.string().nullable());
