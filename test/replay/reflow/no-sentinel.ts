/**
 * @file Preserve the pre-existing active-final-line loss as a separate control.
 * Both frames are saved before the logical-line verdict is applied.
 */
import {digest} from '../digest';
import type {Probe} from '../launch';
import {resetBuffer, resize, settle, writeBytes} from './browser';
import type {Evidence} from './evidence';
import type {Readers} from './observation';
import {logicalLines, noSentinelBytes, primaryParagraphs} from './oracle';

/** Example: a repaired final line is a changed baseline and needs review. */
export async function persistControl(
  evidence: Evidence,
  identity: Pick<Probe, 'revision' | 'actual' | 'build'>,
  before: string[],
  after: string[]
) {
  const expected = primaryParagraphs.slice(0, -1);
  const knownLoss = [...expected.slice(0, -1), 'TAIL123459'];
  const known =
    JSON.stringify(before) === JSON.stringify(expected) && JSON.stringify(after) === JSON.stringify(knownLoss);
  const status = known ? 'known-baseline-gap' : 'changed-baseline';
  await evidence.report({status, ...identity, digest: digest(noSentinelBytes), before, after, expected});
  return status;
}

/** Example: runNoSentinelControl records the original and narrowed synthetic pane. */
export async function runNoSentinelControl(
  {page, revision, actual, build}: Probe,
  evidence: Evidence,
  snapshot: Readers['snapshot']
) {
  await evidence.trace(noSentinelBytes);
  await resetBuffer(page);
  await writeBytes(page, noSentinelBytes);
  await settle(page);
  const original = await snapshot();
  await evidence.image('original.png');
  await resize(page, 9);
  await settle(page);
  const narrowed = await snapshot();
  await evidence.image('narrowed.png');
  const status = await persistControl(
    evidence,
    {revision, actual, build},
    logicalLines(original.lines),
    logicalLines(narrowed.lines)
  );
  if (status === 'changed-baseline')
    throw new Error('No-sentinel control changed: review before interpreting the reflow comparison');
}
