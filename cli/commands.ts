/** @file Decode one CLI invocation for main without running plugin operations. */
import args from 'args';
import type {LaunchFlags} from './launch-policy';

const commands = [
  ['install', 'Install a plugin', ['i']],
  ['uninstall', 'Uninstall a plugin', ['u', 'rm', 'remove']],
  ['list', 'List installed plugins', ['ls']],
  ['search', 'Search for plugins on npm', ['s']],
  ['list-remote', 'List plugins available on npm', ['lsr', 'ls-remote']],
  ['docs', 'Open the npm page of a plugin', ['d', 'h', 'home']],
  ['version', 'Show the version of hyper', []]
] as const;

export type Selection = Readonly<{name: (typeof commands)[number][0]; argument: string}>;
type Parsed = Readonly<{flags: LaunchFlags; command?: Selection}>;
type ArgsParser = Pick<typeof args, 'command' | 'option' | 'parse' | 'sub'> & {
  readonly raw: Readonly<{v?: boolean; verbose?: boolean}>;
};

// SAFETY: args v5 exposes this constructor at runtime; @types/args omits the export.
const Args = (args as typeof args & {Args: new () => ArgsParser}).Args;

// args otherwise searches for an external executable for each named command.
const deferDispatch = () => {};

const registerCommands = (parser: ArgsParser): void => {
  for (const [name, description, aliases] of commands) {
    parser.command(name, description, deferDispatch, [...aliases]);
  }
  parser.command('<default>', 'Launch Hyper', deferDispatch);
  parser.option(['v', 'verbose'], 'Verbose mode', false);
};

/** Example: parsing ['bun', 'hyper', 'ls'] selects list without reading the config. */
export const parseLaunchFlags = (argv: string[], parser: ArgsParser = new Args()): Parsed => {
  registerCommands(parser);
  const parsed = parser.parse(argv, {
    name: 'hyper',
    version: false,
    mri: {boolean: ['v', 'verbose']},
    mainColor: 'yellow',
    subColor: 'dim'
  });
  const positional = [...parser.sub];
  const flags = {
    verbose: parsed.verbose === true || parsed.v === true || parser.raw.verbose === true || parser.raw.v === true,
    positional
  };
  const match = commands.find(
    ([name, , aliases]) => name === positional[0] || aliases.some((alias) => alias === positional[0])
  );
  if (!match) return {flags};
  return {flags, command: {name: match[0], argument: positional[1] ?? ''}};
};
