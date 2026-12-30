/** @file Register document-scoped bootstrap queries and explicit open commands. */
import {windowChannels} from './ipc/window-channels';
import {BrowserWindow, ipcMain} from 'electron';
import type {IpcMainEvent, IpcMainInvokeEvent, WebContents} from 'electron';
import {readFile} from 'node:fs/promises';
import {release} from 'node:os';
import type {OpenPathResult} from '@shared/ipc/bridge';
import {openPathArguments} from './ipc/commands';
import {windowWarning, warnRenderer, type RendererWarning} from './renderer-warning';
import {describeOpenFile} from './utils/describe-open-file';
import {getDecoratedConfig, getDeprecatedConfig} from './plugins';
import type {OpenPermissionStore, OpenInspection} from './open-permissions';
import {rendererEntries} from './renderer-entries';
import {readWindowBell} from './window-bell';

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

/** Example: construct ports with the document registry and process-owned permissions. */
export function windowBootstrapPorts(
  ownsDocument: WindowBootstrapPorts['ownsDocument'],
  permissions: OpenPermissionStore<WebContents>
): WindowBootstrapPorts {
  return {
    ipcMain,
    ownsDocument,
    profile,
    getDecoratedConfig,
    getDeprecatedConfig,
    rendererEntries,
    release,
    readFile,
    inspectFile: describeOpenFile,
    permissions
  };
}

/** Example: a successful lookup exposes only the two advertised file flags. */
export function openPathReply(result: OpenInspection): OpenPathResult {
  if (result.kind === 'described') {
    return {kind: result.kind, directory: result.directory, executable: result.executable};
  }
  return {kind: result.kind};
}

function registerOpenPathHandler(
  ports: WindowBootstrapPorts,
  channel: typeof windowChannels.inspectOpenPath | typeof windowChannels.openPermittedPath,
  run: (owner: WebContents, path: string) => Promise<InspectionResult | {kind: 'not-permitted'}>,
  report: RendererWarning
) {
  ports.ipcMain.handle(channel, async (event, ...args: unknown[]) => {
    const warn = windowWarning(event.sender.id, report);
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
    return openPathReply(result);
  });
}

function registerBootstrapQuery(ports: WindowBootstrapPorts, warn: RendererWarning) {
  ports.ipcMain.on(windowChannels.bootstrap, (event, ...args: unknown[]) => {
    if (!ports.ownsDocument(event) || args.length > 0) {
      warn(windowChannels.bootstrap, args.length > 0 ? 'invalid-arguments' : 'unregistered-document', event.sender.id);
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
}

function registerBellQuery(ports: WindowBootstrapPorts, warn: RendererWarning) {
  ports.ipcMain.handle(windowChannels.bell, async (event, ...args: unknown[]) => {
    if (!ports.ownsDocument(event) || args.length > 0) {
      warn(windowChannels.bell, args.length > 0 ? 'invalid-arguments' : 'unregistered-document', event.sender.id);
      return null;
    }
    const file = ports.getDecoratedConfig(ports.profile(event.sender)).bellSoundURL;
    return readWindowBell(file, ports.readFile, windowWarning(event.sender.id, warn));
  });
}

/** Example: call once before creating windows, alongside clipboard registration. */
export function registerWindowBootstrap(ports: WindowBootstrapPorts, warn: RendererWarning = warnRenderer) {
  registerBootstrapQuery(ports, warn);
  registerBellQuery(ports, warn);
  registerOpenPathHandler(
    ports,
    windowChannels.inspectOpenPath,
    (owner, path) => ports.permissions.inspectOpenPath(owner, path, ports.inspectFile),
    warn
  );
  registerOpenPathHandler(
    ports,
    windowChannels.openPermittedPath,
    (owner, path) => ports.permissions.consumeOpenPermission(owner, path, ports.inspectFile),
    warn
  );
}
