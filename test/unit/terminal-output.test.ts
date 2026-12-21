/** @file Restore visibility regression with delayed parsing and continuous output. */
import {describe, expect, test} from 'bun:test';
import {
  TerminalOutput,
  type OutputTerminal,
  utf8ByteLength,
  isOutputByteOffset,
  findTerminalOutput
} from '../../lib/utils/terminal-output';

const noop = () => {};

function fixture() {
  const writes: {data: string; done: () => void}[] = [];
  let render = noop;
  let content = '';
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
    refresh() {},
    onRender(listener) {
      render = listener;
      return {
        dispose() {
          render = () => {};
        }
      };
    }
  };
  return {writes, element, terminal, paint: () => render(), content: () => content};
}

describe('terminal restore', () => {
  test('withholds old frames until the restore watermark while output continues', async () => {
    const output = new TerminalOutput();
    const f = fixture();
    const acknowledgements: number[] = [];
    output.attach(f.terminal, f.element);
    output.setVisible(false, () => {});
    for (let i = 0; i < 10; i++) output.write(`${i}`, (n) => acknowledgements.push(n));
    let token = 0;
    output.setVisible(true, (value) => {
      token = value;
    });
    output.barrier(token, 10);
    output.write('continued', () => {});
    for (const entry of f.writes.slice(0, 9)) {
      entry.done();
      f.paint();
      expect(f.element.style.opacity).toBe('0');
    }
    f.writes[9].done();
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
    output.write('é\x1B[', (n) => acknowledgements.push(n));
    output.write('31mready', (n) => acknowledgements.push(n));
    output.attach(f.terminal, f.element);
    expect(f.writes.map((w) => w.data).join('')).toBe('é\x1B[31mready');
    f.writes.forEach((w) => w.done());
    await Promise.resolve();
    expect(acknowledgements).toEqual([12]);
    output.detach();
  });

  test('keeps independent panes responsive and rejects a prior restore', async () => {
    const a = new TerminalOutput();
    const b = new TerminalOutput();
    const x = fixture();
    const y = fixture();
    a.attach(x.terminal, x.element);
    b.attach(y.terminal, y.element);
    a.setVisible(false, () => {});
    let old = 0;
    a.setVisible(true, (n) => {
      old = n;
    });
    a.setVisible(false, () => {});
    let current = 0;
    a.setVisible(true, (n) => {
      current = n;
    });
    a.barrier(old, 0);
    x.paint();
    expect(x.element.style.opacity).toBe('0');
    let parsed = false;
    b.write('live', () => {
      parsed = true;
    });
    y.writes[0].done();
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
    output.setVisible(false, () => {});
    output.write('pending', () => {});
    let token = 0;
    output.setVisible(true, (n) => {
      token = n;
    });
    output.detach();
    output.barrier(token, 7);
    const second = fixture();
    output.attach(f.terminal, second.element);
    expect(second.element.style.opacity).toBe('0');
    f.writes[0].done();
    expect(f.content()).toBe('pending');
    f.paint();
    expect(second.element.style.opacity).toBe('');
    output.close();
  });

  test('closure cancels pending acknowledgements and restore timers', () => {
    const output = new TerminalOutput();
    const f = fixture();
    output.attach(f.terminal, f.element);
    let acknowledged = false;
    output.write('pending', () => {
      acknowledged = true;
    });
    output.setVisible(false, () => {});
    output.setVisible(true, () => {});
    output.close();
    f.writes[0].done();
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
    output.setVisible(false, () => {});
    output.setVisible(true, () => {});
    expect(f.element.style.opacity).toBe('0');
    expire();
    expect(f.element.style.opacity).toBe('');
    output.close();
  });
  test('byte counts agree with the transport for UTF-8 and lone surrogates', () => {
    for (const text of ['', 'ascii', 'é', '漢字', '😀', '\uD83D', '\uDE00', 'é😀\x1B[0m']) {
      expect(utf8ByteLength(text)).toBe(Buffer.byteLength(text, 'utf8'));
    }
  });
  test('acknowledges original source bytes across plugin decoration and synthetic writes', async () => {
    const output = new TerminalOutput();
    const f = fixture();
    output.attach(f.terminal, f.element);
    const acknowledgements: number[] = [];
    const first = output.receive('source');
    output.write('decorated longer text', (n) => acknowledgements.push(n), first);
    output.write('local plugin output', (n) => acknowledgements.push(n), null);
    const second = output.receive('é');
    output.write('x', (n) => acknowledgements.push(n), second);
    f.writes.forEach((w) => w.done());
    await Promise.resolve();
    expect(acknowledgements).toEqual([8]);
    output.close();
  });
  test('rejects invalid plugin byte offsets and leaves unknown sessions unallocated', () => {
    for (const value of [-1, 0.1, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '12', null, undefined]) {
      expect(isOutputByteOffset(value)).toBe(false);
    }
    for (const value of [0, 12, Number.MAX_SAFE_INTEGER]) expect(isOutputByteOffset(value)).toBe(true);
    expect(findTerminalOutput('unknown-synthetic-session')).toBeUndefined();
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
      a.write('a', (n) => ackA.push(n));
      b.write('bb', (n) => ackB.push(n));
    }
    x.writes.forEach((w) => w.done());
    y.writes.forEach((w) => w.done());
    expect(ackA).toEqual([]);
    expect(ackB).toEqual([]);
    await Promise.resolve();
    expect(ackA).toEqual([100]);
    expect(ackB).toEqual([200]);
    a.write('next slice', (n) => ackA.push(n));
    x.writes[100].done();
    b.write('closed', (n) => ackB.push(n));
    y.writes[100].done();
    b.close();
    await Promise.resolve();
    expect(ackA).toEqual([100, 110]);
    expect(ackB).toEqual([200]);
    a.write('synthetic', (n) => ackA.push(n), null);
    x.writes[101].done();
    await Promise.resolve();
    expect(ackA).toEqual([100, 110]);
    a.close();
  });
});
