/** @file Built-in renderer commands for opening and copying captured links.
 * Supply the renderer dispatcher with link.open, link.copyUrl and
 * link.copyText handlers for the IDs emitted by app/ui/link-context-menu.ts.
 */
import {asCommandId, type CommandDefinition} from '@shared/types/commands';
import {isJsonObject, type JsonObject} from '@shared/types/json';
import {validWebUrl, visibleLinkText} from '@shared/types/links';
import {isString} from '@shared/types/guards';
import type {RendererCommandHandler} from '../command-registry-handlers';

export const LINK_OPEN = asCommandId('link.open');
export const LINK_COPY_URL = asCommandId('link.copyUrl');
export const LINK_COPY_TEXT = asCommandId('link.copyText');

const urlArgs: JsonObject = {
  type: 'object',
  properties: {url: {type: 'string'}},
  required: ['url'],
  additionalProperties: false
};
const textArgs: JsonObject = {
  type: 'object',
  properties: {text: {type: 'string'}},
  required: ['text'],
  additionalProperties: false
};

/** The dispatcher validates the shape before either handler touches a port. */
export const linkCommandDefinitions: readonly CommandDefinition[] = [
  {id: LINK_OPEN, kind: 'frontend', metadata: {title: 'Open link'}, argsSchema: urlArgs},
  {id: LINK_COPY_URL, kind: 'frontend', metadata: {title: 'Copy URL'}, argsSchema: urlArgs},
  {id: LINK_COPY_TEXT, kind: 'frontend', metadata: {title: 'Copy link text'}, argsSchema: textArgs}
];

export interface LinkCommandPorts {
  readonly open: (url: string) => void;
  readonly copy: (text: string) => Promise<void>;
}

const requiredUrl = (args: unknown): string => {
  const url = isJsonObject(args) ? validWebUrl(args.url) : null;
  if (!url) throw new Error('Invalid external link destination');
  return url;
};

const requiredText = (args: unknown): string => {
  const text = isJsonObject(args) ? args.text : null;
  if (!isString(text)) throw new Error('Invalid link text');
  return visibleLinkText(text);
};

/**
 * Binds the three link commands to host and clipboard ports.
 *
 * @example `createLinkCommandHandlers(ports)[LINK_COPY_TEXT]` copies the
 * validated visible label and never calls the external opener.
 */
export const createLinkCommandHandlers = (ports: LinkCommandPorts): ReadonlyMap<string, RendererCommandHandler> =>
  new Map<string, RendererCommandHandler>([
    [
      LINK_OPEN,
      ({args}) => {
        ports.open(requiredUrl(args));
        return null;
      }
    ],
    [
      LINK_COPY_URL,
      async ({args}) => {
        try {
          await ports.copy(requiredUrl(args));
          return null;
        } catch {
          console.warn('link.copyUrl', 'copy-failed');
          throw new Error('Unable to copy URL');
        }
      }
    ],
    [
      LINK_COPY_TEXT,
      async ({args}) => {
        try {
          await ports.copy(requiredText(args));
          return null;
        } catch {
          console.warn('link.copyText', 'copy-failed');
          throw new Error('Unable to copy link text');
        }
      }
    ]
  ]);
