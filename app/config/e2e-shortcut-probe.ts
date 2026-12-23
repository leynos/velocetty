/** @file Serializes E2E shortcut requests and keeps the completion barrier alive through each press. */
import {isString} from '../utils/runtime-guards';
import type {E2EMarkerSink} from './e2e-marker-sink';
import type {ShortcutOutcome} from './e2e-shortcut-driver';
import {readRequests, type ProbeRequest} from './e2e-shortcut-requests';

type PressDriver = (shortcut: string, token?: string) => Promise<ShortcutOutcome>;

/** Presses one request and reports its outcome under the request's token. */
const pressLine = async (
  {replyPrefix, shortcut}: ProbeRequest,
  marker: E2EMarkerSink,
  press: PressDriver
): Promise<void> => {
  const token = replyPrefix.trim();
  try {
    // The token travels with the command the press emits, so it is not held
    // here: a command from an earlier press that lands during this one keeps
    // its own token rather than borrowing this press's.
    marker(`[e2e] shortcut-probe dispatching ${token}`);
    const outcome = await press(shortcut, token === '' ? undefined : token);
    // The command travels in the reply so a scenario can require the press to
    // have run the command it expected, not merely some command.
    const detail = outcome.kind === 'pressed' ? ` command=${outcome.command}` : '';
    marker(`[e2e] shortcut-probe ${outcome.kind} ${replyPrefix}${shortcut}${detail}`);
  } catch (error) {
    marker(`[e2e] shortcut-probe failed ${replyPrefix}${shortcut}: ${String(error)}`);
  }
};

/** Host operations supplied only by the E2E composition edge; registrations return cancellation. */
export type ShortcutProbePorts = {
  press: PressDriver;
  readRequestFile(file: string, signal: AbortSignal): Promise<string>;
  registerCompletionBarrier(): () => void;
  schedulePoll(callback: () => void): () => void;
};

/** What the composition root supplies so the probe reads no environment itself. */
export type ShortcutProbeDependencies = {
  /** Whether the end-to-end lane started this process. */
  readonly isLaneRunning: boolean;
  /** Receives the probe's marker lines; silent outside the lane. */
  readonly marker: E2EMarkerSink;
  /** The request file the harness named, or `undefined` when it named none. */
  readonly requestFile: string | undefined;
  readonly ports: ShortcutProbePorts;
};

/**
 * Starts pressing the chords the end-to-end harness appends to its file.
 *
 * The harness owns the write side, so this is a command channel rather than a
 * user interface: a line is a request to press that chord. Lines are pressed
 * in order, so a burst of writes cannot interleave two presses.
 *
 * @param dependencies - Lane options and explicit file, barrier and poll ports.
 * @returns A stop function for the lane, or undefined when inactive.
 *
 * @example
 * ```ts
 * startShortcutProbe({isLaneRunning: true, marker, requestFile: '/tmp/requests.txt', ports});
 * // arms nothing when `isLaneRunning` is false
 * ```
 */
export function startShortcutProbe(dependencies: ShortcutProbeDependencies): (() => void) | undefined {
  const {isLaneRunning, marker, requestFile, ports} = dependencies;
  if (!isLaneRunning || requestFile === undefined) return;

  const removeBarrier = ports.registerCompletionBarrier();
  // Read immediately, then after each drain to keep request snapshots serialized.
  const controller = new AbortController(); // Cancellation can change across awaited reads and presses.
  const isStopped = () => controller.signal.aborted;
  let cancelPoll: (() => void) | undefined;
  let offset = 0;
  let reported = false;
  let pressing = false; // The renderer still needs sendSync's barrier until this press settles.
  const readFile = () =>
    ports.readRequestFile(requestFile, controller.signal).catch((error: unknown) => {
      if (!isStopped() && !reported) marker(`[e2e] shortcut-probe read failed: ${String(error)}`);
      reported = true;
    });
  const pressBatch = async (contents: string) => {
    const batch = readRequests(contents, offset);
    for (const request of batch.requests) {
      if (isStopped()) break;
      await pressLine(request, marker, ports.press);
    }
    offset = batch.offset;
  };
  const drain = async () => {
    if (isStopped()) return;
    const contents = await readFile();
    if (isString(contents) && !isStopped()) {
      reported = false;
      pressing = true;
      try {
        await pressBatch(contents);
      } catch (error) {
        if (!isStopped()) marker(`[e2e] shortcut-probe drain failed: ${String(error)}`);
        return;
      } finally {
        pressing = false;
        if (isStopped()) removeBarrier();
      }
    }
    if (!isStopped()) cancelPoll = ports.schedulePoll(() => void drain());
  };
  void drain();
  return () => {
    if (isStopped()) return;
    controller.abort();
    cancelPoll?.();
    if (!pressing) removeBarrier();
  };
}
