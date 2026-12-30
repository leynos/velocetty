/** @file Zod schema registry for IPC command response validation.
 *
 * Each schema mirrors the return type of the corresponding `IpcCommands`
 * entry in `shared/src/types/common.ts`. Object schemas use `.loose()`
 * because plugins can decorate the config with extra fields at runtime.
 */
import {z} from 'zod';

import type {ZodType} from 'zod';
import type {FontWeight} from 'xterm';
import type {IpcCommands} from '../types/common';
import type {OpenPathResult} from './bridge';
import {CURSOR_STYLE_CONFIG_KEY} from '../types/config';

// ---------------------------------------------------------------------------
// Composable sub-schemas
// ---------------------------------------------------------------------------

/** xterm FontWeight: named weights, CSS numeric strings, or raw numbers. */
const fontWeightSchema: ZodType<FontWeight> = z.union([
  z.enum(['normal', 'bold', '100', '200', '300', '400', '500', '600', '700', '800', '900']),
  z.number()
]);

/** Terminal colour palette. */
const colorMapSchema = z
  .object({
    black: z.string(),
    blue: z.string(),
    cyan: z.string(),
    green: z.string(),
    lightBlack: z.string(),
    lightBlue: z.string(),
    lightCyan: z.string(),
    lightGreen: z.string(),
    lightMagenta: z.string(),
    lightRed: z.string(),
    lightWhite: z.string(),
    lightYellow: z.string(),
    magenta: z.string(),
    red: z.string(),
    white: z.string(),
    yellow: z.string()
  })
  .loose();

/** Profile-level configuration fields. */
const profileConfigSchema = z
  .object({
    backgroundColor: z.string(),
    bell: z.union([z.literal('SOUND'), z.literal(false)]),
    bellSound: z.string().nullable(),
    bellSoundURL: z.string().nullable(),
    borderColor: z.string(),
    colors: colorMapSchema,
    copyOnSelect: z.boolean(),
    css: z.string(),
    cursorAccentColor: z.string(),
    cursorBlink: z.boolean(),
    cursorColor: z.string(),
    [CURSOR_STYLE_CONFIG_KEY]: z.enum(['BEAM', 'UNDERLINE', 'BLOCK']),
    disableLigatures: z.boolean(),
    env: z.record(z.string(), z.string()),
    fontFamily: z.string(),
    fontSize: z.number(),
    fontWeight: fontWeightSchema,
    fontWeightBold: fontWeightSchema,
    foregroundColor: z.string(),
    imageSupport: z.boolean(),
    letterSpacing: z.number(),
    lineHeight: z.number(),
    macOptionSelectionMode: z.string(),
    modifierKeys: z
      .object({
        altIsMeta: z.boolean(),
        cmdIsMeta: z.boolean()
      })
      .optional(),
    padding: z.string(),
    preserveCWD: z.boolean(),
    quickEdit: z.boolean(),
    screenReaderMode: z.boolean(),
    scrollback: z.number(),
    selectionColor: z.string(),
    shell: z.string(),
    shellArgs: z.array(z.string()),
    showHamburgerMenu: z.union([z.boolean(), z.literal('')]),
    showWindowControls: z.union([z.boolean(), z.literal('left'), z.literal('')]),
    termCSS: z.string(),
    uiFontFamily: z.string().optional(),
    webGLRenderer: z.boolean(),
    webGLRendererMaxContexts: z.int().min(1),
    webLinksActivationKey: z.enum(['ctrl', 'alt', 'meta', 'shift', '']),
    windowSize: z.tuple([z.number(), z.number()]).optional(),
    workingDirectory: z.string()
  })
  .loose();

const deprecatedPluginConfigSchema = z.object({css: z.array(z.string())}).loose();

/** Root-level configuration fields. */
const rootConfigSchema = z
  .object({
    autoUpdatePlugins: z.union([z.boolean(), z.string()]),
    defaultSSHApp: z.boolean(),
    disableAutoUpdates: z.boolean(),
    updateChannel: z.enum(['stable', 'canary']),
    useConpty: z.boolean().optional()
  })
  .loose();

/** Fully resolved configOptions = root + profile + defaultProfile + profiles. */
const configProfileSchema = z
  .object({
    name: z.string(),
    config: profileConfigSchema.partial()
  })
  .loose();

const configOptionsSchema = rootConfigSchema
  .extend(profileConfigSchema.shape)
  .extend({
    defaultProfile: z.string(),
    profiles: z.array(configProfileSchema)
  })
  .loose();

/** Shared command-definition payload used by runtime plugin command sync. */
const commandMetadataSchema = z
  .object({
    title: z.string(),
    category: z.string().optional(),
    description: z.string().optional(),
    keywords: z.array(z.string()).optional(),
    icon: z.string().optional()
  })
  .loose();

const commandDefinitionSchema = z
  .object({
    id: z.string(),
    kind: z.enum(['frontend', 'backend']),
    metadata: commandMetadataSchema,
    defaultWhen: z.string().optional(),
    argsSchema: z.record(z.string(), z.unknown()).optional(),
    resultSchema: z.record(z.string(), z.unknown()).optional()
  })
  .loose();

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/**
 * Runtime schema for every `IpcCommands` return type, keyed by command name.
 * Used by the transport layer to validate main-process responses before they
 * reach application code.
 *
 * The `satisfies` constraint ensures every `IpcCommands` key has a
 * corresponding schema. Per-key output types are not constrained against
 * `IpcCommands` return types because zod v4 `.loose()` infers output
 * properties as optional (`$loose` mode); runtime validation is the purpose
 * of this registry, and the `RendererCommandTransport` interface already
 * guarantees the correct return type at call sites.
 */
/** One config validation diagnostic, as the main process reports it. */
const settingsDiagnosticSchema = z
  .object({
    path: z.string(),
    message: z.string(),
    suggestedFix: z.string(),
    docHint: z.string().optional(),
    defaultHint: z.string().optional()
  })
  .loose();

/** The config file's state, discriminated by `kind`. */
const settingsFileStatusSchema = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('ok')}).loose(),
  z.object({kind: z.literal('missing')}).loose(),
  z.object({kind: z.literal('unparseable'), diagnostics: z.array(settingsDiagnosticSchema)}).loose(),
  z.object({kind: z.literal('unreadable'), diagnostics: z.array(settingsDiagnosticSchema)}).loose(),
  z.object({kind: z.literal('invalid'), diagnostics: z.array(settingsDiagnosticSchema)}).loose(),
  z.object({kind: z.literal('legacy-json')}).loose()
]);

/** Everything the settings tab renders from. */
const settingsSnapshotSchema = z
  .object({
    revision: z.number(),
    filePath: z.string(),
    fileStatus: settingsFileStatusSchema,
    userValues: z.record(z.string(), z.json()),
    defaultValues: z.record(z.string(), z.json()),
    profileOverriddenKeys: z.array(z.string())
  })
  .loose();

/** The result of one write or reset. */
const settingsWriteOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('applied'), snapshot: settingsSnapshotSchema}).loose(),
  z.object({kind: z.literal('rejected'), diagnostics: z.array(settingsDiagnosticSchema)}).loose(),
  z.object({kind: z.literal('failed'), reason: z.string(), detail: z.string().optional()}).loose()
]);

export const ipcResponseSchemas = {
  getLoadedPluginVersions: z.array(z.object({name: z.string(), version: z.string().optional()})),
  getPaths: z.object({plugins: z.array(z.string()), localPlugins: z.array(z.string())}),
  getBasePaths: z.object({path: z.string(), localPath: z.string()}),
  getDeprecatedConfig: z.record(z.string(), deprecatedPluginConfigSchema),
  getDecoratedConfig: configOptionsSchema,
  getDecoratedKeymaps: z.record(z.string(), z.array(z.string())),
  getRuntimePluginCommands: z.array(commandDefinitionSchema),
  'clipboard.readFileArguments': z.string().nullable(),
  'clipboard.readFilePaths': z.array(z.string()),
  'clipboard.readText': z.string(),
  'clipboard.writeText': z.void(),
  'settings:getSnapshot': settingsSnapshotSchema,
  'settings:setValue': settingsWriteOutcomeSchema,
  'settings:resetValue': settingsWriteOutcomeSchema
} satisfies Record<keyof IpcCommands, ZodType>;

const openPathResultSchema: ZodType<OpenPathResult> = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('described'), directory: z.boolean(), executable: z.boolean()}),
  z.strictObject({kind: z.literal('not-permitted')}),
  z.strictObject({kind: z.literal('missing')}),
  z.strictObject({kind: z.literal('denied')}),
  z.strictObject({kind: z.literal('unavailable')})
]);

/** File operations expose only the configured sound and approved file attributes. */
export const fileResponses = {
  readBell: z.string().nullable(),
  inspectOpenPath: openPathResultSchema,
  openPermittedPath: openPathResultSchema
};

const entry = z.object({name: z.string(), version: z.string().nullable(), url: z.url({protocol: /^file$/})});
export const windowSnapshot = z.object({
  name: z.string(),
  release: z.string(),
  config: ipcResponseSchemas.getDecoratedConfig,
  entries: z.array(entry),
  deprecated: ipcResponseSchemas.getDeprecatedConfig
});

// Electron loads this module in each renderer document, so validated bootstrap
// state remains local to that document's module graph.
