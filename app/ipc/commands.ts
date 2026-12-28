/** @file Renderer requests. Edit shared/src/ipc/requests.ts and run bun bin/sync-shared-schema.mjs. */
import {z} from 'zod';
import type {IpcCommands} from '@shared/types/common';

export const openPathArguments = z.tuple([
  z
    .string()
    .min(1)
    .refine((path) => !path.includes('\0'))
]);
const none = z.tuple([]);
const identifier = z.tuple([z.string().min(1).max(1024)]);
export const requestSchemas = {
  getLoadedPluginVersions: none,
  getPaths: none,
  getBasePaths: none,
  getDeprecatedConfig: none,
  getDecoratedConfig: identifier,
  getDecoratedKeymaps: none,
  getRuntimePluginCommands: none,
  'clipboard.readFileArguments': identifier,
  'clipboard.readFilePaths': none,
  'clipboard.readText': none,
  'clipboard.writeText': z.tuple([z.string()]),
  'settings:getSnapshot': none,
  'settings:setValue': z.tuple([z.unknown(), z.unknown()]),
  'settings:resetValue': z.tuple([z.unknown()])
} satisfies Record<keyof IpcCommands, z.ZodType>;
