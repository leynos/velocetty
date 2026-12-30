/**
 * @file Validate and emit the comparison result for one filmstrip cycle.
 * It keeps parser assertions and console output outside synchronized.ts while
 * relying on the pure classifier in filmstrip.ts for comparison decisions.
 */
import {
  requireCheckpointText,
  requiresStrictComparison,
  verifyPair,
  type CheckpointText,
  type JsonObject,
  type Picture,
  type Revision
} from './filmstrip';
import {persistJsonReport} from './filmstrip-persistence';

export type ComparisonResult = ReturnType<typeof verifyPair>;
export type ComparisonReporter = (mode: string, result: ComparisonResult) => void;
export type JsonReportWriter = (file: string, report: JsonObject) => Promise<void>;
export type FilmstripReportInput = Readonly<{
  reportFile: string;
  report: JsonObject;
  mode: string;
  control: readonly (Picture & CheckpointText)[];
  synchronized: readonly (Picture & CheckpointText)[];
  revision: Revision;
}>;
export type FilmstripReportPorts = Readonly<{writeJson: JsonReportWriter; report: ComparisonReporter}>;

const defaultReportPorts: FilmstripReportPorts = {
  writeJson: (file, report) => persistJsonReport(file, report),
  report: reportComparisonToConsole
};

/** Example: compareFilmstrips validates the parser checkpoints before judging a synchronized pair. */
export function compareFilmstrips(
  control: readonly (Picture & CheckpointText)[],
  synchronized: readonly (Picture & CheckpointText)[],
  revision: Revision
) {
  requireCheckpointText(control);
  requireCheckpointText(synchronized);
  return verifyPair(control, synchronized, requiresStrictComparison(revision));
}

/** Example: emitComparison reports one result through a supplied logger. */
export function emitComparison(mode: string, result: ComparisonResult, report: ComparisonReporter) {
  report(mode, result);
}

/** Example: reportComparisonToConsole writes one validated mode and result for the CLI operator. */
export function reportComparisonToConsole(mode: string, result: ComparisonResult) {
  console.log(mode, result);
}

/** Example: finishFilmstripCycle writes its JSON before emitting a validated comparison. */
export async function finishFilmstripCycle(input: FilmstripReportInput, ports = defaultReportPorts) {
  await ports.writeJson(input.reportFile, input.report);
  const result = compareFilmstrips(input.control, input.synchronized, input.revision);
  emitComparison(input.mode, result, ports.report);
  return result;
}
