/** @file Decode one CLI invocation without reporting usage or touching process state. */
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

export type UsageRequest = Readonly<{kind: 'help'}> | Readonly<{kind: 'unknown-option'; option: string}>;

export type ParseLaunchResult =
  | Readonly<{kind: 'invocation'; flags: LaunchFlags; command?: Selection}>
  | Readonly<{kind: 'usage'; request: UsageRequest}>;

type ParseOptions = Readonly<{
  exit: Readonly<{help: false; version: false}>;
  help: false;
  mainColor: 'yellow';
  mri: Readonly<{boolean: readonly ['v', 'verbose']}>;
  name: 'hyper';
  subColor: 'dim';
  version: false;
}>;

type ParserConfig = {
  help: boolean;
  version: boolean;
  exit: {help: boolean; version: boolean};
  name: string | null;
};

export type LaunchParser = Omit<Pick<typeof args, 'command' | 'option' | 'sub' | 'showHelp'>, 'parse'> & {
  readonly config: ParserConfig;
  readonly raw: Readonly<{v?: boolean; verbose?: boolean}>;
  parse: (argv: string[], options: ParseOptions) => {readonly v?: boolean; readonly verbose?: boolean};
};

// SAFETY: args v5 exposes this constructor at runtime; @types/args omits the export.
const Args = (args as typeof args & {Args: new () => LaunchParser}).Args;

// args otherwise searches for an external executable for each named command.
const deferDispatch = () => {};

const registerCommands = (parser: LaunchParser): void => {
  for (const [name, description, aliases] of commands) {
    parser.command(name, description, deferDispatch, [...aliases]);
  }
  parser.command('<default>', 'Launch Hyper', deferDispatch);
  parser.option(['v', 'verbose'], 'Verbose mode', false);
  parser.option('help', 'Output usage information');
  parser.command('help', 'Display help', deferDispatch);
};

/** Create a fresh parser whose help and exit behaviour is controlled by its caller. */
export const createLaunchParser = (): LaunchParser => {
  const parser = new Args();
  parser.config.help = false;
  parser.config.version = false;
  parser.config.exit.help = false;
  parser.config.exit.version = false;
  parser.config.name = 'hyper';
  registerCommands(parser);
  return parser;
};

const isOptionToken = (token: string): boolean => token.startsWith('-') && token !== '-';

const hasOnlyShortFlags = (token: string, accepted: string): boolean => {
  if (!token.startsWith('-') || token.startsWith('--')) return false;
  const letters = token.slice(1);
  return letters.length > 0 && [...letters].every((letter) => accepted.includes(letter));
};

const isHelpOption = (token: string): boolean =>
  token === '--help' || token === '-h' || (hasOnlyShortFlags(token, 'hv') && token.includes('h'));

const isVerboseOption = (token: string): boolean =>
  (token.startsWith('--') && token.slice(2).split('=', 1)[0] === 'verbose') || hasOnlyShortFlags(token, 'v');

const requestForOption = (token: string): UsageRequest =>
  isHelpOption(token) ? {kind: 'help'} : {kind: 'unknown-option', option: token};

const findUsageRequest = (argv: string[]): UsageRequest | undefined => {
  const tokens = argv.slice(2);
  const terminator = tokens.indexOf('--');
  const options = terminator === -1 ? tokens : tokens.slice(0, terminator);
  const usageToken = options.find((token) => isOptionToken(token) && (isHelpOption(token) || !isVerboseOption(token)));
  if (usageToken) return requestForOption(usageToken);
  const firstArgument = tokens.find((token) => !isOptionToken(token));
  return firstArgument === 'help' ? {kind: 'help'} : undefined;
};

/** Example: parsing ['bun', 'hyper', 'ls'] selects list without reporting usage. */
export const parseLaunchFlags = (argv: string[], parser: LaunchParser): ParseLaunchResult => {
  const usage = findUsageRequest(argv);
  if (usage) return {kind: 'usage', request: usage};

  const parsed = parser.parse(argv, {
    exit: {help: false, version: false},
    help: false,
    mainColor: 'yellow',
    mri: {boolean: ['v', 'verbose']},
    name: 'hyper',
    subColor: 'dim',
    version: false
  });
  const positional = [...parser.sub];
  const flags = {
    verbose: parsed.verbose === true || parsed.v === true || parser.raw.verbose === true || parser.raw.v === true,
    positional
  };
  const match = commands.find(
    ([name, , aliases]) => name === positional[0] || aliases.some((alias) => alias === positional[0])
  );
  if (!match) return {kind: 'invocation', flags};
  return {kind: 'invocation', flags, command: {name: match[0], argument: positional[1] ?? ''}};
};
