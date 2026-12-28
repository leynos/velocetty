/** @file Register document-scoped bootstrap queries and explicit open commands. */
import {BrowserWindow, ipcMain} from 'electron';
import type {IpcMainEvent, IpcMainInvokeEvent, WebContents} from 'electron';
import {readFile} from 'node:fs/promises';
import {release} from 'node:os';
import type {OpenPathResult} from '@shared/ipc/bridge';
import {openPathArguments} from './ipc/commands';
import {warnRenderer, fileErrorCategory, type RendererWarning} from './renderer-warning';
import {describeOpenFile} from './utils/describe-open-file';
import {getDecoratedConfig, getDeprecatedConfig} from './plugins';
import {openPermissions, type OpenPermissionStore} from './open-permissions';
import {rendererEntries} from './renderer-entries';
import {ownsDocument} from './renderer-requests';

export {permitOpen} from './open-permissions';

type DocumentEvent = Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>;
type InspectionResult = Awaited<ReturnType<typeof describeOpenFile>>;
type IpcResult = OpenPathResult | string | null | undefined;
type BootstrapIpc = Readonly<{
  handle(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => IpcResult | Promise<IpcResult>
  ): void;
  on(channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void): void;
}>;

export type WindowBootstrapPorts = Readonly<{
  ipcMain: BootstrapIpc;
  ownsDocument(event: DocumentEvent): boolean;
  profile(sender: WebContents): string;
  getDecoratedConfig: typeof getDecoratedConfig;
  getDeprecatedConfig: typeof getDeprecatedConfig;
  rendererEntries: typeof rendererEntries;
  release(): string;
  readFile(path: string): Promise<Uint8Array>;
  inspectFile(path: string): Promise<InspectionResult>;
  permissions: OpenPermissionStore<WebContents>;
}>;

function profile(sender: WebContents) {
  const win = BrowserWindow.fromWebContents(sender);
  if (!win) throw new Error('Missing application window');
  return win.profileName;
}

const defaultPorts: WindowBootstrapPorts = {
  ipcMain,
  ownsDocument,
  profile,
  getDecoratedConfig,
  getDeprecatedConfig,
  rendererEntries,
  release,
  readFile,
  inspectFile: describeOpenFile,
  permissions: openPermissions
};

function registerOpenPathHandler(
  ports: WindowBootstrapPorts,
  channel: 'window:inspectOpenPath' | 'window:openPermittedPath',
  run: (owner: WebContents, path: string) => Promise<InspectionResult | {kind: 'not-permitted'}>,
  warn: RendererWarning
) {
  ports.ipcMain.handle(channel, async (event, ...args: unknown[]) => {
    if (!ports.ownsDocument(event)) {
      warn(channel, 'unregistered-document');
      return {kind: 'not-permitted'};
    }
    const request = openPathArguments.safeParse(args);
    if (!request.success) {
      warn(channel, 'invalid-arguments');
      return {kind: 'not-permitted'};
    }
    const result = await run(event.sender, request.data[0]);
    if (result.kind === 'not-permitted') warn(channel, 'denied');
    else if (result.kind !== 'described') warn(channel, result.kind);
    return result;
  });
}

/** Example: call once before creating windows, alongside clipboard registration. */
export function registerWindowBootstrap(
  ports: WindowBootstrapPorts = defaultPorts,
  warn: RendererWarning = warnRenderer
) {
  ports.ipcMain.on('window:bootstrap', (event, ...args: unknown[]) => {
    if (!ports.ownsDocument(event) || args.length > 0) {
      warn('window:bootstrap', args.length > 0 ? 'invalid-arguments' : 'unregistered-document');
      event.returnValue = null;
      return;
    }
    const name = ports.profile(event.sender);
    event.returnValue = {
      name,
      config: ports.getDecoratedConfig(name),
      release: ports.release(),
      entries: ports.rendererEntries(),
      deprecated: ports.getDeprecatedConfig()
    };
  });
  ports.ipcMain.handle('window:bell', async (event, ...args: unknown[]) => {
    if (!ports.ownsDocument(event) || args.length > 0) {
      warn('window:bell', args.length > 0 ? 'invalid-arguments' : 'unregistered-document');
      return null;
    }
    const file = ports.getDecoratedConfig(ports.profile(event.sender)).bellSoundURL;
    if (!file) return null;
    try {
      const contents = await ports.readFile(file);
      return Buffer.from(contents).toString('base64');
    } catch (error) {
      warn('window:bell', fileErrorCategory(error));
      return null;
    }
  });
  registerOpenPathHandler(
    ports,
    'window:inspectOpenPath',
    (owner, path) => ports.permissions.inspectOpenPath(owner, path, ports.inspectFile),
    warn
  );
  registerOpenPathHandler(
    ports,
    'window:openPermittedPath',
    (owner, path) => ports.permissions.consumeOpenPermission(owner, path, ports.inspectFile),
    warn
  );
}
