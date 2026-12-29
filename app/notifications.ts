/** @file Fetch and validate notifications for the active renderer. */
import {notificationLink} from './utils/notification-link';
import type {BrowserWindow} from 'electron';

import fetch from 'electron-fetch';
import ms from 'ms';
import {z} from 'zod';

import {version} from './package.json';

const NEWS_URL = 'https://hyper-news.now.sh';
const absentLinks = new Set<unknown>([undefined, null, '']);
// Both optional fields mirror the renderer's contract for this event: a
// message without a link or a dismissal flag is still worth showing, and the
// renderer already renders it that way. Requiring them here would discard the
// whole message over a missing decorative field.
const notificationSchema = z
  .object({
    text: z.string(),
    url: notificationLink,
    dismissable: z.boolean().default(true)
  })
  .loose();
const notificationMessageSchema = z.union([z.literal(''), notificationSchema]);

/** Example: receiveNotification({text: 'Update'}, show) delivers a message without a link. */
export function receiveNotification(input: unknown, show: (message: z.output<typeof notificationSchema>) => void) {
  const message = notificationMessageSchema.parse(input || '');
  if (message === '') {
    console.log('No matching notification messages');
    return;
  }
  const original = z.object({url: z.unknown().optional()}).parse(input).url;
  if (!message.url && !absentLinks.has(original)) {
    console.warn('[notification]', {category: 'invalid-web-link'});
  }
  show(message);
}

export default function fetchNotifications(win: BrowserWindow) {
  const {rpc} = win;
  const retry = (err?: Error) => {
    setTimeout(() => fetchNotifications(win), ms('30m'));
    if (err) {
      console.error('Notification messages fetch error', err.stack);
    }
  };
  console.log('Checking for notification messages');
  fetch(NEWS_URL, {
    headers: {
      'X-Hyper-Version': version,
      'X-Hyper-Platform': process.platform
    }
  })
    .then((res) => res.json())
    .then((data) => {
      receiveNotification(data.message, (message) => rpc.emit('add notification', message));
      retry();
    })
    .catch(retry);
}
