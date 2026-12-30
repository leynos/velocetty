/** @file Print a blank checklist or audit recorded native displays. Example: bun test/replay/hidpi/qualification/run.ts plan */
import {readFile} from 'node:fs/promises';
import {z} from 'zod';
import {compareHost, inspect, inspectChrome} from './inspect';
import {checklist, packagePresent, crop, expand, key, manifest, regressions, type Manifest, type Trial} from './matrix';
import {fourPane, checkWorkload} from './workload';

async function checkRow(row: Trial) {
  const identity = {id: key(row), hardware: row.hardware, bundle: row.bundle, version: row.version};
  try {
    const result = await inspect(row);
    return {...identity, ...result, status: result.gaps.length > 0 ? 'incomplete' : 'observed'};
  } catch (error) {
    return {...identity, status: 'failed', reason: reason(error)};
  }
}

function reason(error: unknown) {
  // Neither malformed input nor Zod's original values belong in a published report.
  if (error instanceof z.ZodError) return `Invalid evidence at ${error.issues[0].path.join('.')}`;
  if (!(error instanceof Error)) return 'Missing or unreadable evidence';
  if (error.name === 'Error' && !('code' in error)) return error.message;
  return 'Missing or unreadable evidence';
}

async function reviewRows(input: Manifest) {
  const rows = [];
  for (const row of expand(input.rows)) {
    if (row.status === 'recorded') rows.push(await checkRow(row));
    else rows.push({id: key(row), status: row.status, reason: row.status === 'unsupported' ? row.reason : undefined});
  }
  return rows;
}

async function reviewWorkload(input: Manifest['fourPane']) {
  if (!input) return null;
  try {
    return await fourPane(input.folder);
  } catch {
    // An unreadable capture is failed evidence, not a malformed manifest.
    return null;
  }
}

async function review(input: Manifest) {
  const rows = await reviewRows(input);
  const workload = input.fourPane;
  const comparison = workload?.performance ? regressions(workload.performance) : null;
  const stress = await reviewWorkload(workload);
  const holds = checkWorkload(stress, comparison);
  if (rows.some(({status}) => status !== 'observed')) holds.push('Incomplete display matrix');
  if (!packagePresent(input)) holds.push('Workload package absent from display trials');
  return {
    rows,
    stress,
    comparison,
    holds,
    manualReview: 'Mixed-display moves, theme, font, input mapping and package identity require host review'
  };
}

async function run([command, file, detail]: string[]) {
  if (command === 'plan') return {rows: checklist()};
  if (command === 'chrome') return inspectChrome(file, Number(detail));
  if (command === 'host') return compareHost(file, crop.parse(JSON.parse(detail)));
  if (command === 'workload') return fourPane(file);
  if (command !== 'audit' || !file) throw new Error('Expected plan, audit, chrome, host or workload');
  return audit(file);
}

async function audit(file: string) {
  const raw = await readFile(file, 'utf8');
  const result = await review(manifest.parse(JSON.parse(raw)));
  if (result.holds.length > 0) process.exitCode = 1;
  return result;
}

try {
  const output = await run(process.argv.slice(2));
  console.log(JSON.stringify(output, null, 2));
} catch (error) {
  console.error(reason(error));
  process.exitCode = 2;
}
