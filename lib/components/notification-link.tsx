/** @file Recheck the actual link destination when the user activates a notification. */
import type {MouseEvent} from 'react';

type Props = Readonly<{href: string; open: (url: string) => void}>;

/** Example: both update and message links validate their current target on click. */
export const activateWebLink = (open: Props['open']) => (event: MouseEvent<HTMLAnchorElement>) => {
  event.preventDefault();
  const url = URL.parse(event.currentTarget.href);
  if (url && ['http:', 'https:'].includes(url.protocol)) open(url.href);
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
