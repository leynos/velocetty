/** @file Preserve notification text when an optional web link is unusable. */
import {z} from 'zod';

const webUrl = z.url({protocol: /^https?$/});

/** Example: notificationLink.parse('ssh://example.org') returns null. */
export const notificationLink = z.preprocess((value) => {
  const accepted = webUrl.safeParse(value).data;
  if (!accepted && value !== undefined && value !== null && value !== '')
    console.warn('[notification]', {category: 'invalid-web-link'});
  return accepted ?? null;
}, z.string().nullable());
