/** @file Recheck the actual link destination when the user activates a notification.
 * Notifications uses NotificationLink and activateWebLink to check links before opening the browser.
 */
import type {MouseEvent} from 'react';

type Props = Readonly<{href: string; open: (url: string) => void}>;

function webDestination(href: string) {
  const url = URL.parse(href);
  return url && ['http:', 'https:'].includes(url.protocol) ? url.href : null;
}

/** Example: both update and message links validate their current target on click. */
export const activateWebLink = (open: Props['open']) => (event: MouseEvent<HTMLAnchorElement>) => {
  event.preventDefault();
  const destination = webDestination(event.currentTarget.href);
  if (destination) open(destination);
  else console.warn('[notification]', {category: 'invalid-web-link'});
};

/** Example: a decorated notification cannot switch an HTTPS link to a non-web destination. */
export function NotificationLink({href, open}: Props) {
  return (
    <a style={{color: '#fff'}} onClick={activateWebLink(open)} href={href}>
      more
    </a>
  );
}
