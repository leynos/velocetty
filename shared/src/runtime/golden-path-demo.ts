/** @file Golden path demonstration plugin manifest and static contributions. */
import {asCommandId, type CommandDefinition, type CommandId} from '../types/commands';
import type {JsonObject} from '../types/json';
import {isString} from '../types/guards';

/** Stable plugin identifier used for namespaced settings persistence. */
export const GOLDEN_PATH_PLUGIN_ID = 'velocetty.golden-path-demo';
/** Stable command identifier registered by the golden path plugin. */
export const GOLDEN_PATH_COMMAND_ID = asCommandId('plugins:golden-path-demo:announce');
/** Default keybinding shipped by the golden path plugin. */
export const GOLDEN_PATH_KEYBINDING = 'ctrl+alt+shift+g';

/** Settings payload persisted under `config.plugins[pluginId]`. */
export type GoldenPathPluginSettings = {
  readonly enabled: boolean;
  readonly message: string;
  readonly tabPrefix: string;
};

/** Default settings for the golden path demonstration plugin. */
export const goldenPathSettingsDefaults: GoldenPathPluginSettings = {
  enabled: true,
  message: 'Golden path plugin command invoked.',
  tabPrefix: 'GP'
};

/** JSON-schema-compatible settings descriptor used by the plugin manifest. */
export const goldenPathSettingsSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    enabled: {
      type: 'boolean',
      description: 'Controls whether runtime command and keybinding contributions are active.'
    },
    message: {
      type: 'string',
      minLength: 1,
      description: 'Notification text emitted when the plugin command is invoked.'
    },
    tabPrefix: {
      type: 'string',
      minLength: 1,
      description: 'Prefix rendered by the tab decoration provider for each tab title.'
    }
  },
  required: ['enabled', 'message', 'tabPrefix']
} satisfies JsonObject;

/** Command registered by the golden path plugin when enabled. */
export const goldenPathCommandDefinition: CommandDefinition = {
  id: GOLDEN_PATH_COMMAND_ID,
  kind: 'frontend',
  metadata: {
    title: 'Golden Path: Announce',
    category: 'Plugins',
    description: 'Demonstration command registered through the plugin runtime.',
    keywords: ['plugin', 'golden-path', 'demo']
  }
};

/** Shared tab decoration shape returned by runtime plugin providers. */
export type RuntimeTabDecorationBadge = {
  readonly text?: string;
  readonly icon?: string;
  readonly tooltip?: string;
  readonly kind?: 'info' | 'warn' | 'error';
};

export type RuntimeTabDecorationWidget = {
  readonly icon: string;
  readonly command: CommandId;
  readonly tooltip?: string;
};

export type RuntimeTabDecoration = {
  readonly title?: string | undefined;
  readonly subtitle?: string;
  readonly badges?: readonly RuntimeTabDecorationBadge[];
  readonly widgets?: readonly RuntimeTabDecorationWidget[];
};

/** Context passed to runtime tab decoration providers. */
export type RuntimeTabDecorationContext = {
  readonly tabId: string;
  readonly tabIndex: number;
  readonly active: boolean;
  readonly hasActivity: boolean;
  readonly title?: string | undefined;
  /** `settings` marks the singleton settings tab. */
  readonly tabType?: 'terminal' | 'settings';
};

/** Runtime tab decoration provider contribution contract. */
export type RuntimeTabDecorationProvider = {
  readonly id: string;
  readonly priority: number;
  readonly provideDecoration: (
    context: RuntimeTabDecorationContext,
    settings: JsonObject
  ) => RuntimeTabDecoration | null | undefined;
};

/** Runtime plugin manifest contract for roadmap 1.3.1 contributions. */
export type RuntimePluginManifest = {
  readonly id: string;
  readonly version: string;
  readonly displayName: string;
  readonly description: string;
  readonly settingsSchema: Readonly<JsonObject>;
  readonly settingsDefaults: Readonly<JsonObject>;
  readonly commands: readonly CommandDefinition[];
  readonly keybindings: Readonly<Record<string, readonly string[]>>;
  readonly tabDecorationProviders: readonly RuntimeTabDecorationProvider[];
};

/** Manifest for the built-in golden path demonstration plugin. */
export const goldenPathPluginManifest: RuntimePluginManifest = {
  id: GOLDEN_PATH_PLUGIN_ID,
  version: '1.0.0',
  displayName: 'Golden Path Demonstration Plugin',
  description: 'Built-in runtime plugin that demonstrates manifest, settings, command, and keybinding flow.',
  settingsSchema: goldenPathSettingsSchema,
  settingsDefaults: {...goldenPathSettingsDefaults},
  commands: [{...goldenPathCommandDefinition}],
  keybindings: {
    [GOLDEN_PATH_COMMAND_ID]: [GOLDEN_PATH_KEYBINDING]
  },
  tabDecorationProviders: [
    {
      id: 'title-prefix',
      priority: 100,
      provideDecoration: (context, settings) => {
        // `settings` is a JsonObject index signature, so the value must be
        // narrowed before use. Destructuring reaches the key without the
        // subscript that `noPropertyAccessFromIndexSignature` forbids, and
        // without the dot access that rule would rewrite a subscript into.
        const {tabPrefix} = settings;
        const prefix =
          isString(tabPrefix) && tabPrefix.trim().length > 0 ? tabPrefix : goldenPathSettingsDefaults.tabPrefix;
        const baseTitle = context.title && context.title.length > 0 ? context.title : 'Shell';
        const activitySuffix = context.hasActivity ? '!' : '';
        return {
          title: `[${prefix}${activitySuffix}] ${baseTitle}`
        };
      }
    }
  ]
};

/** Deterministic list of runtime manifests loaded by the plugin runtime. */
export const runtimePluginManifests: readonly RuntimePluginManifest[] = [goldenPathPluginManifest];
