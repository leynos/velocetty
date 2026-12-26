/** @file Restore visibility regression with delayed parsing and continuous output. */
import {describe, expect, test} from 'bun:test';
import {requiredAt} from '../testUtils/required-at';
import {TerminalOutput, type OutputTerminal, type TerminalOutputReport} from '../../lib/utils/terminal-output';
import {shouldRestoreOutput} from '../../lib/utils/output-restore-barrier';
import {createTerminalOutputReporter, type EnrichedTerminalOutputReport} from '../../lib/utils/output-reporter';

const noop = () => {};

function fixture() {
  const writes: {data: string; done: () => void}[] = [];
  let render = noop;
  let content = '';
  let refreshes = 0;
  // SAFETY: TerminalOutput only reads and writes this double's style.opacity.
  const element = {style: {opacity: ''}} as HTMLElement;
  const terminal: OutputTerminal = {
    rows: 24,
    write(data, done) {
      writes.push({
        data,
        done: () => {
          content += data;
          done();
        }
      });
    },
    refresh() {
      refreshes++;
    },
    onRender(listener) {
      render = listener;
      return {
        dispose() {
          render = () => {};
        }
      };
    }
  };
  return {writes, element, terminal, paint: () => render(), content: () => content, refreshes: () => refreshes};
}

function writeSource(output: TerminalOutput, data: string, acknowledge: (bytes: number) => void): number {
  const sourceBytes = output.recordReceivedBytes(data);
  output.write({data, acknowledge, source: {kind: 'offset', bytes: sourceBytes}});
  return sourceBytes;
}

describe('terminal restore', () => {
  test('withholds old frames until the restore watermark while output continues', async () => {
    const output = new TerminalOutput();
    const f = fixture();
    const acknowledgements: number[] = [];
    output.attach(f.terminal, f.element);
    output.updateVisibility(false, () => {});
    for (let i = 0; i < 10; i++) writeSource(output, `${i}`, (n) => acknowledgements.push(n));
    let token = 0;
    output.updateVisibility(true, (value) => {
      token = value;
    });
    output.barrier(token, 10);
    writeSource(output, 'continued', () => {});
    for (const entry of f.writes.slice(0, 9)) {
      entry.done();
      f.paint();
      expect(f.element.style.opacity).toBe('0');
    }
    requiredAt(f.writes, 9).done();
    expect(f.element.style.opacity).toBe('0');
    f.paint();
    expect(f.element.style.opacity).toBe('');
    await Promise.resolve();
    expect(acknowledgements).toEqual([10]);
    expect(f.writes).toHaveLength(11);
    output.detach();
  });

  test('preserves startup chunks and multibyte acknowledgement offsets', async () => {
    const output = new TerminalOutput();
    const f = fixture();
    const acknowledgements: number[] = [];
    writeSource(output, 'é\x1B[', (n) => acknowledgements.push(n));
    writeSource(output, '31mready', (n) => acknowledgements.push(n));
    output.attach(f.terminal, f.element);
    writeSource(output, '!', (n) => acknowledgements.push(n));
    expect(f.writes.map((w) => w.data).join('')).toBe('é\x1B[31mready!');
    f.writes.forEach((w) => w.done());
    await Promise.resolve();
    expect(acknowledgements).toEqual([13]);
    output.detach();
  });

  test('keeps independent panes responsive and rejects a prior restore', async () => {
    const a = new TerminalOutput();
    const b = new TerminalOutput();
    const x = fixture();
    const y = fixture();
    a.attach(x.terminal, x.element);
    b.attach(y.terminal, y.element);
    a.updateVisibility(false, () => {});
    let old = 0;
    a.updateVisibility(true, (n) => {
      old = n;
    });
    a.updateVisibility(false, () => {});
    let current = 0;
    a.updateVisibility(true, (n) => {
      current = n;
    });
    a.barrier(old, 0);
    x.paint();
    expect(x.element.style.opacity).toBe('0');
    let parsed = false;
    writeSource(b, 'live', () => {
      parsed = true;
    });
    requiredAt(y.writes, 0).done();
    await Promise.resolve();
    expect(parsed).toBe(true);
    expect(y.element.style.opacity).toBe('');
    a.barrier(current, 0);
    x.paint();
    expect(x.element.style.opacity).toBe('');
    a.detach();
    b.detach();
  });
  test('retains the restore barrier during a terminal remount', () => {
    const output = new TerminalOutput();
    const f = fixture();
    output.attach(f.terminal, f.element);
    output.updateVisibility(false, () => {});
    writeSource(output, 'pending', () => {});
    let token = 0;
    output.updateVisibility(true, (n) => {
      token = n;
    });
    output.detach();
    output.barrier(token, 7);
    const second = fixture();
    output.attach(f.terminal, second.element);
    expect(second.element.style.opacity).toBe('0');
    requiredAt(f.writes, 0).done();
    expect(f.content()).toBe('pending');
    expect(requiredAt(f.writes, 0).data).toBe('pending');
    f.paint();
    expect(second.element.style.opacity).toBe('');
    output.close();
  });

  test('keeps the first barrier target and requires a fresh render before reveal', () => {
    const output = new TerminalOutput();
    const f = fixture();
    output.attach(f.terminal, f.element);
    output.updateVisibility(false, () => {});
    writeSource(output, 'x', () => {});
    let token = 0;
    output.updateVisibility(true, (value) => {
      token = value;
    });
    output.barrier(token, 1);
    output.barrier(token, 100);
    requiredAt(f.writes, 0).done();
    expect(f.element.style.opacity).toBe('0');
    f.paint();
    expect(f.element.style.opacity).toBe('');
    output.close();
  });

  test('closure cancels pending acknowledgements and restore timers', async () => {
    const output = new TerminalOutput();
    const f = fixture();
    output.attach(f.terminal, f.element);
    let acknowledged = false;
    writeSource(output, 'pending', () => {
      acknowledged = true;
    });
    output.updateVisibility(false, () => {});
    output.updateVisibility(true, () => {});
    output.close();
    requiredAt(f.writes, 0).done();
    await Promise.resolve();
    expect(acknowledged).toBe(false);
  });

  test('bounds the visibility wait when the main process never answers', () => {
    let expire = noop;
    const output = new TerminalOutput((callback) => {
      expire = callback;
      return () => {};
    });
    const f = fixture();
    output.attach(f.terminal, f.element);
    output.updateVisibility(false, () => {});
    output.updateVisibility(true, () => {});
    expect(f.element.style.opacity).toBe('0');
    expire();
    expect(f.element.style.opacity).toBe('');
    output.close();
  });
  test('timeout refreshes the current grid and reports current parser progress', () => {
    let expire = noop;
    const reports: TerminalOutputReport[] = [];
    const output = new TerminalOutput(
      (callback) => {
        expire = callback;
        return noop;
      },
      {report: (event) => reports.push(event)}
    );
    const f = fixture();
    output.attach(f.terminal, f.element);
    output.updateVisibility(false, () => {});
    let token = 0;
    output.updateVisibility(true, (value) => {
      token = value;
    });
    writeSource(output, 'a', () => {});
    writeSource(output, 'b', () => {});
    output.barrier(token, 2);
    requiredAt(f.writes, 0).done();
    expire();
    expect(f.refreshes()).toBe(1);
    expect(f.element.style.opacity).toBe('');
    expect(reports.at(-1)).toMatchObject({kind: 'timeout', target: 2, completed: 1});
    output.close();
    expect(reports.filter(({kind}) => kind === 'closed')).toHaveLength(0);
  });

  test('reports barrier, hide cancellation and terminal close latency once per restore', () => {
    let now = 20;
    const reports: TerminalOutputReport[] = [];
    const expiries: (() => void)[] = [];
    const output = new TerminalOutput(
      (callback) => {
        expiries.push(callback);
        return noop;
      },
      {now: () => now, report: (event) => reports.push(event)}
    );
    const f = fixture();
    output.attach(f.terminal, f.element);

    output.updateVisibility(false, noop);
    now = 30;
    let token = 0;
    output.updateVisibility(true, (value) => {
      token = value;
    });
    now = 36;
    output.barrier(token, 4);
    expect(reports.at(-1)).toMatchObject({kind: 'barrier', target: 4, latencyMs: 6});

    now = 40;
    output.updateVisibility(false, noop);
    expect(reports.at(-1)).toMatchObject({kind: 'closed', target: 4, latencyMs: 10});
    const afterHide = reports.length;
    requiredAt(expiries, 0)();
    expect(reports).toHaveLength(afterHide);

    now = 50;
    output.updateVisibility(true, noop);
    now = 58;
    output.close();
    expect(reports.at(-1)).toMatchObject({kind: 'closed', target: undefined, latencyMs: 8});
    expect(reports.filter(({kind}) => kind === 'closed')).toHaveLength(2);
  });
  test('does not report closure after a restore revealed or before any restore', () => {
    const reports: TerminalOutputReport[] = [];
    const output = new TerminalOutput(undefined, {report: (event) => reports.push(event)});
    const f = fixture();
    output.attach(f.terminal, f.element);
    output.updateVisibility(false, noop);
    let token = 0;
    output.updateVisibility(true, (value) => {
      token = value;
    });
    output.barrier(token, 0);
    f.paint();
    expect(reports.at(-1)?.kind).toBe('revealed');
    output.close();
    expect(reports.filter(({kind}) => kind === 'closed')).toHaveLength(0);

    const neverRestored: TerminalOutputReport[] = [];
    const idle = new TerminalOutput(undefined, {report: (event) => neverRestored.push(event)});
    idle.close();
    expect(neverRestored).toEqual([]);
  });
  test('acknowledges original source bytes across plugin decoration and synthetic writes', async () => {
    const output = new TerminalOutput();
    const f = fixture();
    output.attach(f.terminal, f.element);
    const acknowledgements: number[] = [];
    const acknowledge = (n: number) => acknowledgements.push(n);
    const first = output.recordReceivedBytes('source');
    output.write({data: 'decorated longer text', acknowledge, source: {kind: 'offset', bytes: first}});
    output.write({data: 'local plugin output', acknowledge, source: {kind: 'offset', bytes: null}});
    const second = output.recordReceivedBytes('é');
    output.write({data: 'x', acknowledge, source: {kind: 'offset', bytes: second}});
    f.writes.forEach((w) => w.done());
    await Promise.resolve();
    expect(acknowledgements).toEqual([8]);
    output.close();
  });
  test('coalesces each parser slice independently per session and cancels closed acknowledgements', async () => {
    const a = new TerminalOutput();
    const b = new TerminalOutput();
    const x = fixture();
    const y = fixture();
    a.attach(x.terminal, x.element);
    b.attach(y.terminal, y.element);
    const ackA: number[] = [];
    const ackB: number[] = [];
    for (let i = 0; i < 100; i++) {
      writeSource(a, 'a', (n) => ackA.push(n));
      writeSource(b, 'bb', (n) => ackB.push(n));
    }
    x.writes.forEach((w) => w.done());
    y.writes.forEach((w) => w.done());
    expect(ackA).toEqual([]);
    expect(ackB).toEqual([]);
    await Promise.resolve();
    expect(ackA).toEqual([100]);
    expect(ackB).toEqual([200]);
    writeSource(a, 'next slice', (n) => ackA.push(n));
    requiredAt(x.writes, 100).done();
    writeSource(b, 'closed', (n) => ackB.push(n));
    requiredAt(y.writes, 100).done();
    b.close();
    await Promise.resolve();
    expect(ackA).toEqual([100, 110]);
    expect(ackB).toEqual([200]);
    a.write({data: 'synthetic', acknowledge: (n) => ackA.push(n), source: {kind: 'offset', bytes: null}});
    requiredAt(x.writes, 101).done();
    await Promise.resolve();
    expect(ackA).toEqual([100, 110]);
    a.close();
  });
  test('reports restore progress without terminal content or session identity', () => {
    const reports: EnrichedTerminalOutputReport[] = [];
    let now = 10;
    let expire = noop;
    const output = new TerminalOutput(
      (callback) => {
        expire = callback;
        return noop;
      },
      {
        now: () => now,
        report: createTerminalOutputReporter((event) => reports.push(event))
      }
    );
    const f = fixture();
    output.attach(f.terminal, f.element);
    output.updateVisibility(false, () => {});
    let token = 0;
    output.updateVisibility(true, (value) => {
      token = value;
    });
    output.barrier(token, 0);
    now = 15;
    f.paint();
    expect(reports.map(({kind}) => kind)).toEqual(['requested', 'barrier', 'revealed']);
    expect(reports.map(({sequence}) => sequence)).toEqual([1, 2, 3]);
    expect(reports[2]).toMatchObject({latencyMs: 5, restoreCount: 1, revealCount: 1, timeoutCount: 0});
    output.updateVisibility(false, noop);
    output.updateVisibility(true, noop);
    expire();
    expect(reports.at(-1)?.kind).toBe('timeout');
    output.close();
    expect(reports.at(-1)?.kind).toBe('timeout');
    const beforeExpiry = reports.length;
    expire();
    expect(reports).toHaveLength(beforeExpiry);
    const allowed = new Set([
      'kind',
      'token',
      'target',
      'received',
      'completed',
      'latencyMs',
      'sequence',
      'restoreCount',
      'revealCount',
      'timeoutCount'
    ]);
    for (const report of reports) {
      expect(Object.keys(report).filter((key) => !allowed.has(key))).toEqual([]);
    }
  });

  test('restore eligibility is the conjunction of visible document and active root', () => {
    expect(shouldRestoreOutput({documentHidden: false, isActiveRootGroup: true})).toBe(true);
    expect(shouldRestoreOutput({documentHidden: true, isActiveRootGroup: true})).toBe(false);
    expect(shouldRestoreOutput({documentHidden: false, isActiveRootGroup: false})).toBe(false);
  });
});
