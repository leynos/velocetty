/** @file Confirm that a real renderer error reaches the spawn driver's critical-error filter. */
import {expect, test} from 'bun:test';
import {spawnConsoleProbe} from './spawn-console-probe';

const e2eTest = process.env.RUN_E2E === '1' ? test : test.skip;

e2eTest(
  'spawn detects an error from the real Electron console',
  async () => {
    const {code, signal, tracker} = await spawnConsoleProbe('console');
    expect({code, signal}, tracker.getOutput().slice(-2000)).toEqual({code: 0, signal: null});
    expect(tracker.getDiagnosticOutput()).toContain('[e2e] renderer-ready');
    const output = tracker.getDiagnosticOutput();
    expect(tracker.extractCriticalRendererErrors()).toEqual(['probe failure']);
    // A development extension may wrap console.error and supply its own source URL.
    expect(output).toMatch(/\[e2e\]\[renderer-error\] \S+:\d+ probe failure/);
  },
  40_000
);
