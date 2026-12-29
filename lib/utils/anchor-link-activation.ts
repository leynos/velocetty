/**
 * @file Bind visible renderer anchors and captured menu targets for one mount.
 * `lib/index.tsx` installs the listener per renderer root; `dom-link.ts`
 * resolves anchors and `web-link.ts` applies the native activation gesture.
 */
import type {CommandResult} from '@shared/types/commands';
import type {LinkMenuCommand, LinkTarget} from '@shared/types/links';
import {anchorLinkTarget, nearestAnchor} from './dom-link';
import {isPrimaryLinkActivation} from './web-link';

type Ports = {
  readonly document: Document;
  readonly isMac: boolean;
  readonly invoke: (command: LinkMenuCommand, source: 'menu' | 'ui') => Promise<CommandResult>;
  readonly menu: (link: LinkTarget, selection: string) => void;
  readonly subscribe: (handle: (command: LinkMenuCommand) => void) => () => void;
  readonly notify: () => void;
};

/** Bind once per renderer root. For example, call the returned disposer before unmounting. */
export function bindAnchorLinks(ports: Ports): () => void {
  const dispatch = async (command: LinkMenuCommand, source: 'menu' | 'ui') => {
    const result = await ports.invoke(command, source);
    if (result.status === 'error') {
      console.warn('link-command', command.id, result.error.code);
      ports.notify();
    }
  };
  const click = (event: MouseEvent) => {
    if (!isPrimaryLinkActivation(event, ports.isMac) || !nearestAnchor(event.target)) return;
    // Suppress in-app navigation even when the destination is rejected.
    event.preventDefault();
    event.stopPropagation();
    const target = anchorLinkTarget(event.target);
    if (target) void dispatch({id: 'link.open', args: {url: target.url}}, 'ui');
  };
  const context = (event: MouseEvent) => {
    const target = anchorLinkTarget(event.target);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    ports.menu(target, ports.document.getSelection()?.toString() ?? '');
  };
  const unsubscribe = ports.subscribe((command) => void dispatch(command, 'menu'));
  ports.document.addEventListener('click', click, true);
  ports.document.addEventListener('contextmenu', context, true);
  return () => {
    unsubscribe();
    ports.document.removeEventListener('click', click, true);
    ports.document.removeEventListener('contextmenu', context, true);
  };
}
