/** @file Exercise marker identity and hard and soft boundaries in normal-buffer selections. */
import {expect, test} from 'bun:test';
import {resizeWithSelection} from '../../lib/utils/resize-selection';

function row(text: string, isWrapped = false) {
  return {
    text,
    isWrapped,
    translateToString(trim: boolean, start?: number, end?: number) {
      const cells = trim ? this.text : this.text.padEnd(5);
      return cells.slice(start, end);
    }
  };
}

function fixture(selected = 'bc\ndef') {
  const lines = [row('prior'), row('abc'), row('defgh'), row('next')];
  const range = {start: {x: 1, y: 1}, end: {x: 3, y: 2}};
  const buffer = {
    type: 'normal',
    get length() {
      return lines.length;
    },
    baseY: 1,
    cursorY: 2,
    getLine: (y: number) => lines[y]
  };
  const markers = lines.map((_, line) => ({
    line,
    disposed: 0,
    dispose() {
      this.disposed++;
    }
  }));
  const calls: number[][] = [];
  const term = {
    buffer: {active: buffer},
    cols: 5,
    rows: 3,
    selection: selected,
    getSelectionPosition: () => range,
    getSelection: () => term.selection,
    hasSelection: () => Boolean(term.selection),
    registerMarker: (offset: number) => markers[buffer.baseY + buffer.cursorY + offset],
    select: (x: number, y: number, length: number) => {
      calls.push([x, y, length]);
      term.selection = selected;
    },
    clearSelection: () => {
      term.selection = '';
    }
  };
  const fit = (change = () => {}) =>
    resizeWithSelection(term, () => {
      term.rows++;
      term.selection = '';
      change();
    });
  return {lines, range, buffer, markers, calls, term, fit};
}

for (const separator of ['\n', '\r\n']) {
  test(`hard lines with ${JSON.stringify(separator)} retain their cell span after scrollback moves`, () => {
    const f = fixture(`bc${separator}def`);
    f.fit(() => {
      f.lines.shift();
      for (const marker of f.markers) marker.line--;
    });
    expect(f.calls).toEqual([[1, 0, 7]]);
    expect(f.term.selection).toBe(`bc${separator}def`);
    expect(f.markers.map((marker) => marker.disposed)).toEqual([0, 1, 1, 0]);
  });
}

test('a single selected row follows its marker past an identical neighbour', () => {
  const f = fixture('bc');
  f.range.end.y = 1;
  f.fit(() => {
    f.lines[2] = row('abc');
    f.markers[1].line = 2;
  });
  expect(f.calls).toEqual([[1, 2, 2]]);
});

test('mixed soft and hard boundaries preserve text without counting separators as cells', () => {
  const f = fixture('bcdefgh\nne');
  f.range.end = {x: 2, y: 3};
  f.lines[2].isWrapped = true;
  f.fit();
  expect(f.calls).toEqual([[1, 1, 11]]);
});

function partial() {
  const f = fixture('bcdef');
  f.lines[1].isWrapped = true;
  f.lines[2].isWrapped = true;
  f.lines[3].isWrapped = true;
  return f;
}

test('a stable partial wrap chain anchors unselected prefix and suffix rows too', () => {
  const f = partial();
  f.fit();
  expect(f.calls).toEqual([[1, 1, 7]]);
  expect(f.markers.map((marker) => marker.disposed)).toEqual([1, 1, 1, 1]);
});

const faults = {
  'trimmed prefix': (f) => {
    f.markers[0].line = -1;
  },
  'detached suffix': (f) => {
    f.lines[3].isWrapped = false;
  },
  'changed prefix': (f) => {
    f.lines[0].text = 'other';
  },
  'changed suffix': (f) => {
    f.lines[3].text = 'other';
  },
  'diverging markers': (f) => {
    f.markers[2].line++;
  },
  'changed width': (f) => {
    f.term.cols++;
  },
  'replacement selection': (f) => {
    f.term.selection = 'new';
  }
} satisfies Record<string, (f: ReturnType<typeof fixture>) => void>;

for (const [reason, change] of Object.entries(faults)) {
  test(`partial wraps refuse a ${reason} and release all markers`, () => {
    const f = partial();
    f.fit(() => change(f));
    expect(f.calls).toEqual([]);
    expect(f.markers.map((marker) => marker.disposed)).toEqual([1, 1, 1, 1]);
  });
}

test('a normal-buffer marker cannot anchor an alternate-buffer selection', () => {
  const f = fixture();
  f.buffer.type = 'alternate';
  f.fit();
  expect(f.calls).toEqual([]);
  expect(f.markers.every((marker) => marker.disposed === 0)).toBe(true);
});

test('a rectangular selection must not become a linear selection', () => {
  const f = fixture('bc\nef');
  f.fit();
  expect(f.calls).toEqual([]);
  expect(f.markers.every((marker) => marker.disposed === 0)).toBe(true);
});

test('a hard break cannot be restored across a new soft continuation', () => {
  const f = fixture();
  f.fit(() => {
    f.lines[2].isWrapped = true;
  });
  expect(f.calls).toEqual([]);
  expect(f.markers.map((marker) => marker.disposed)).toEqual([0, 1, 1, 0]);
});

test('matching text from a narrower rectangle cannot establish a linear range', () => {
  const f = fixture('abc\ndef');
  f.range.start.x = 0;
  f.fit();
  expect(f.calls).toEqual([]);
  expect(f.markers.every((marker) => marker.disposed === 0)).toBe(true);
});

test('a trimmed prefix at the scrollback boundary leaves the chain unverifiable', () => {
  const f = partial();
  f.lines[0].isWrapped = true;
  f.fit();
  expect(f.calls).toEqual([]);
  expect(f.markers.every((marker) => marker.disposed === 0)).toBe(true);
});

test('a width change recalculates the span across unchanged hard lines', () => {
  const f = fixture();
  f.fit(() => {
    f.term.cols = 7;
  });
  expect(f.calls).toEqual([[1, 1, 9]]);
});

test('a selected suffix can anchor to the preceding soft-wrapped row', () => {
  const f = fixture('bc');
  f.range.end.y = 1;
  f.lines[1].isWrapped = true;
  f.fit();
  expect(f.calls).toEqual([[1, 1, 2]]);
  expect(f.markers.map((marker) => marker.disposed)).toEqual([1, 1, 0, 0]);
});

for (const width of [5, 7]) {
  test(`a selected prefix with an unselected continuation after fitting to ${width} columns`, () => {
    const f = fixture('bc');
    f.range.end.y = 1;
    f.lines[2].isWrapped = true;
    f.fit(() => {
      f.term.cols = width;
    });
    expect(f.calls).toEqual(width === 5 ? [[1, 1, 2]] : []);
    expect(f.markers.map((marker) => marker.disposed)).toEqual([0, 1, 1, 0]);
  });
}

test('non-breaking spaces survive xterm clipboard normalization', () => {
  const f = fixture('b c');
  f.range.end = {x: 4, y: 1};
  f.lines[1] = row('ab\u00A0c');
  f.fit();
  expect(f.calls).toEqual([[1, 1, 3]]);
});

test('matching clipboard text cannot conceal a changed non-breaking space', () => {
  const f = fixture('b c');
  f.range.end = {x: 4, y: 1};
  f.lines[1] = row('ab\u00A0c');
  f.fit(() => {
    f.lines[1] = row('ab c');
  });
  expect(f.calls).toEqual([]);
});

test('a selected prefix cannot unwrap as a complete record after losing its suffix', () => {
  const f = fixture('abcdeXYZ');
  f.lines[1].text = 'abcde';
  f.lines[2] = row('XYZuv', true);
  f.range.start.x = 0;
  f.fit(() => {
    f.term.cols = 10;
    f.lines[1] = row('abcdeXYZ');
    f.lines[2] = row('next');
    f.markers[2].line = -1;
  });
  expect(f.calls).toEqual([]);
  expect(f.markers.map((marker) => marker.disposed)).toEqual([0, 1, 1, 0]);
});

test('a mouse endpoint at the start of a continuation restores the preceding cells', () => {
  const f = fixture('bcde');
  f.lines[1] = row('abcde');
  f.lines[2].isWrapped = true;
  f.range.end.x = 0;
  f.fit();
  expect(f.calls).toEqual([[1, 1, 4]]);
  expect(f.term.selection).toBe('bcde');
  expect(f.markers.map((marker) => marker.disposed)).toEqual([0, 1, 1, 0]);
});

test('a trailing hard break cannot be recreated by selecting cells up to the previous edge', () => {
  const f = fixture('bc\n');
  f.range.end.x = 0;
  f.fit();
  expect(f.calls).toEqual([]);
  expect(f.markers.every((marker) => marker.disposed === 0)).toBe(true);
});

test('an out-of-bounds start is rejected before any marker is registered', () => {
  const f = fixture('\ndef');
  f.range.start.x = f.term.cols;
  f.fit(() => {
    f.term.cols++;
  });
  expect(f.markers.every((marker) => marker.disposed === 0)).toBe(true);
  expect(f.calls).toEqual([]);
});

test('same-width selection rejects different trailing blanks even when trimmed text matches', () => {
  const f = fixture('bc');
  f.range.end.y = 1;
  f.fit(() => {
    const original = f.lines[1].translateToString.bind(f.lines[1]);
    f.lines[1].translateToString = (trim, start, end) => (trim ? original(trim, start, end) : 'abc ');
  });
  expect(f.calls).toEqual([]);
  expect(f.markers[1].disposed).toBe(1);
});

for (const trailing of ['\u00A0', ' ']) {
  test(`unwrap retains a populated trailing space U+${trailing.codePointAt(0)?.toString(16)}`, () => {
    const f = fixture('abcdeXY ');
    f.lines[1] = row('abcde');
    f.lines[2] = row(`XY${trailing}`, true);
    f.range.start.x = 0;
    f.fit(() => {
      f.term.cols = 10;
      f.lines[1] = row(`abcdeXY${trailing}`);
      f.lines[2] = row('next');
      f.markers[2].line = -1;
    });
    expect(f.calls).toEqual([[0, 1, 8]]);
  });
}
