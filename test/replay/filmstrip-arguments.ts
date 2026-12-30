/**
 * @file Parse the synchronized-filmstrip command line.
 * The lifecycle module consumes this validated shape instead of interpreting
 * process arguments while acquiring runtime resources.
 */
import type {Renderer, Revision} from './filmstrip';

const renderers = ['webgl', 'canvas', 'dom'] as const;
const revisions = ['5.3', '5.5', '6.0'] as const;

export type ProbeArguments = Readonly<{
  destination: string;
  entry: string;
  binary: string;
  renderer: Renderer;
  revision: Revision;
  rounds: number;
}>;

function requiredArgument(value: string | undefined, message: string): string {
  if (value) return value;
  throw new Error(message);
}

function supportedValue<T extends string>(value: string | undefined, choices: readonly T[], message: string): T {
  const match = choices.find((choice) => choice === value);
  if (match !== undefined) return match;
  throw new Error(message);
}

function parseRounds(flags: readonly string[]): number {
  if (flags.length === 0) return 1;
  if (flags.length !== 1) throw new Error('Unexpected probe option');
  if (flags[0] !== '--stress') throw new Error('Unexpected probe option');
  return 10;
}

/** Example: parseProbeArguments(['out', 'packaged', 'app', 'dom', '6.0']).rounds is 1. */
export function parseProbeArguments(args: readonly string[]): ProbeArguments {
  const destination = requiredArgument(args[0], 'Expected destination, entry and Electron');
  const entry = requiredArgument(args[1], 'Expected destination, entry and Electron');
  const binary = requiredArgument(args[2], 'Expected destination, entry and Electron');
  const renderer = supportedValue(args[3], renderers, 'Specify a renderer');
  const requestedRevision = requiredArgument(args[4], 'Missing revision');
  const revision = supportedValue(requestedRevision, revisions, 'Unsupported revision');
  const rounds = parseRounds(args.slice(5));
  return {destination, entry, binary, renderer, revision, rounds};
}
