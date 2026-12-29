/** @file Decode one CLI invocation for main without running plugin operations. */
import args from 'args';
import type {LaunchFlags} from './launch';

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

// args otherwise searches for an external executable for each named command.
const deferDispatch = () => {};
for (const [name, description, aliases] of commands) {
  args.command(name, description, deferDispatch, [...aliases]);
}
args.command('<default>', 'Launch Hyper', deferDispatch);
args.option(['v', 'verbose'], 'Verbose mode', false);

/** Example: parsing ['bun', 'hyper', 'ls'] selects list without reading the config. */
export const parseLaunchFlags = (argv: string[]): Parsed => {
  const parsed = args.parse(argv, {
    name: 'hyper',
    version: false,
    mri: {boolean: ['v', 'verbose']},
    mainColor: 'yellow',
    subColor: 'dim'
  });
  const positional = [...args.sub];
  const flags = {verbose: parsed.verbose === true, positional};
  const match = commands.find(
    ([name, , aliases]) => name === positional[0] || aliases.some((alias) => alias === positional[0])
  );
  if (!match) return {flags};
  return {flags, command: {name: match[0], argument: positional[1] ?? ''}};
};
