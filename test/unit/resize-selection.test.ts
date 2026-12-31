/** @file Check synchronous selection preservation around pane fitting without an Electron process. */
import {expect, test} from 'bun:test';
import {resizeWithSelection} from '../../lib/utils/resize-selection';

function fixture() {
  const range = {start: {x: 2, y: 27}, end: {x: 7, y: 27}};
  const line = {
    text: 'a 界界e\u0301!',
    isWrapped: false,
    translateToString: (_trim: boolean, start?: number, end?: number) =>
      start === 2 && end === 7 ? '界界e\u0301' : line.text
  };
  const next = {...line};
  const buffer = {
    type: 'normal',
    length: 38,
    baseY: 20,
    cursorY: 10,
    getLine: (y: number) => {
      if (y === 27) return line;
      if (y === 28) return next;
    }
  };
  const marker = {
    line: 27,
    disposed: false,
    dispose: () => {
      marker.disposed = true;
    }
  };
  const selected = '界界e\u0301';
  const calls: number[][] = [];
  const term = {
    rows: 18,
    cols: 60,
    buffer: {active: buffer},
    selection: selected,
    getSelectionPosition: () => (term.selection ? range : undefined),
    getSelection: () => term.selection,
    hasSelection: () => Boolean(term.selection),
    registerMarker: (offset: number) => {
      expect(offset).toBe(-3);
      return marker;
    },
    select: (x: number, y: number, length: number) => {
      calls.push([x, y, length]);
      term.selection = selected;
    },
    clearSelection: () => {
      term.selection = '';
    }
  };
  const resize = () => {
    term.cols++;
    term.rows++;
    term.selection = '';
  };
  return {range, line, next, buffer, marker, term, selected, calls, resize};
}

test('the same unwrapped cells retain their selection across row and column changes', () => {
  const {term, resize, calls, selected, marker} = fixture();
  resizeWithSelection(term, resize);
  expect(selected.length).toBe(4);
  expect(calls).toEqual([[2, 27, 5]]);
  expect(term.selection).toBe(selected);
  expect(marker.disposed).toBe(true);
});

type ChangeSet = Record<string, (f: ReturnType<typeof fixture>) => void>;
const ambiguous = {
  'changed line': ({line}) => {
    line.text = 'x 界界e\u0301!';
  },
  'changed selected text': ({line}) => {
    line.translateToString = (trim) => (trim ? line.text : 'other');
  },
  'buffer switch': ({term, buffer}) => {
    term.buffer.active = {...buffer};
  },
  'trimmed line': ({marker}) => {
    marker.line = -1;
  },
  'moved marker with missing destination': ({marker}) => {
    marker.line--;
  },
  'reflow from previous line': ({line}) => {
    line.isWrapped = true;
  },
  'reflow into next line': ({next}) => {
    next.isWrapped = true;
  },
  'narrower than selection': ({term}) => {
    term.cols = 4;
  },
  'row count unchanged': ({term}) => {
    term.rows--;
  },
  'existing selection': ({term, selected}) => {
    term.selection = selected;
  },
  'new selection': ({term}) => {
    term.selection = 'different';
  }
} satisfies ChangeSet;

for (const [name, change] of Object.entries(ambiguous)) {
  test(`never guess the selected range after resize: ${name}`, () => {
    const f = fixture();
    resizeWithSelection(f.term, () => {
      f.resize();
      change(f);
    });
    expect(f.calls).toEqual([]);
    expect(f.marker.disposed).toBe(true);
  });
}

const excluded = {
  'no selection': ({term}) => {
    term.selection = '';
  },
  'alternate buffer': ({buffer}) => {
    buffer.type = 'alternate';
  },
  'multiple lines with inconsistent selected text': ({range}) => {
    range.end.y++;
  },
  'wrapped line without a prefix': ({line}) => {
    line.isWrapped = true;
  }
} satisfies ChangeSet;

for (const [name, change] of Object.entries(excluded)) {
  test(`skip capture for ${name}`, () => {
    const f = fixture();
    change(f);
    resizeWithSelection(f.term, f.resize);
    expect(f.term.rows).toBe(19);
    expect(f.calls).toEqual([]);
    expect(f.marker.disposed).toBe(false);
  });
}

test('a failed fit disposes the temporary marker and propagates the error', () => {
  const {term, marker} = fixture();
  expect(() =>
    resizeWithSelection(term, () => {
      throw new Error('fit');
    })
  ).toThrow('fit');
  expect(marker.disposed).toBe(true);
});

test('an unexpected result from select is cleared immediately', () => {
  const {term, resize} = fixture();
  term.select = () => {
    term.selection = 'incorrect';
  };
  resizeWithSelection(term, resize);
  expect(term.selection).toBe('');
});

function wrappedFixture() {
  const lines = ['P12345-', '1', 'P12345-'].map((text, index) => ({
    text,
    isWrapped: index === 1,
    translateToString(_trim: boolean, start?: number, end?: number) {
      return this.text.slice(start, end);
    }
  }));
  const range = {start: {x: 0, y: 0}, end: {x: 1, y: 1}};
  const buffer = {type: 'normal', length: lines.length, baseY: 0, cursorY: 6, getLine: (y: number) => lines[y]};
  const markers = lines.map((_, line) => ({
    line,
    disposeCount: 0,
    dispose() {
      this.disposeCount++;
    }
  }));
  const calls: number[][] = [];
  const term = {
    cols: 7,
    rows: 15,
    selection: 'P12345-1',
    buffer: {active: buffer},
    getSelectionPosition: () => range,
    getSelection: () => term.selection,
    hasSelection: () => Boolean(term.selection),
    registerMarker: (offset: number): (typeof markers)[number] | undefined => markers[buffer.cursorY + offset],
    select: (column: number, row: number, length: number) => {
      calls.push([column, row, length]);
      term.selection = 'P12345-1';
    },
    clearSelection: () => {
      term.selection = '';
    }
  };
  const resize = () => {
    term.rows = 13;
    term.selection = '';
  };
  return {term, lines, markers, range, calls, resize};
}

test('a 15 to 13 row tab shift preserves an eight-cell PTY record wrapped at seven columns', () => {
  const {term, markers, calls, resize} = wrappedFixture();
  resizeWithSelection(term, resize);
  expect(calls).toEqual([[0, 0, 8]]);
  expect(term.selection).toBe('P12345-1');
  expect(markers.map((marker) => marker.disposeCount)).toEqual([1, 1, 0]);
});

type WrappedFixture = ReturnType<typeof wrappedFixture>;
const unstableWraps = {
  'changed width': ({term}) => {
    term.cols++;
  },
  'unchanged height': ({term}) => {
    term.rows = 15;
  },
  'swapped buffer': ({term}) => {
    term.buffer.active = {...term.buffer.active};
  },
  'changed first row': ({lines}) => {
    lines[0].text = 'P99999-';
  },
  'changed continuation': ({lines}) => {
    lines[1].text = '2';
  },
  'changed text outside the selected suffix': ({lines}) => {
    lines[1].text = '1other';
  },
  'new hard line break': ({lines}) => {
    lines[1].isWrapped = false;
  },
  'new wrap from the preceding row': ({lines}) => {
    lines[0].isWrapped = true;
  },
  'new wrap into the following row': ({lines}) => {
    lines[2].isWrapped = true;
  },
  'trimmed first marker': ({markers}) => {
    markers[0].line = -1;
  },
  'moved continuation marker': ({markers}) => {
    markers[1].line++;
  }
} satisfies Record<string, (f: WrappedFixture) => void>;

for (const [name, change] of Object.entries(unstableWraps)) {
  test(`do not restore a wrapped range after a ${name}`, () => {
    const f = wrappedFixture();
    resizeWithSelection(f.term, () => {
      f.resize();
      change(f);
    });
    expect(f.calls).toEqual([]);
    expect(f.term.selection).toBe('');
    expect(f.markers.map((marker) => marker.disposeCount)).toEqual([1, 1, 0]);
  });
}

test('a replacement selection takes precedence over a wrapped range', () => {
  const {term, resize, calls, markers} = wrappedFixture();
  resizeWithSelection(term, () => {
    resize();
    term.selection = 'replacement';
  });
  expect(calls).toEqual([]);
  expect(term.selection).toBe('replacement');
  expect(markers.map((marker) => marker.disposeCount)).toEqual([1, 1, 0]);
});

test('a hard break between matching fragments prevents capture', () => {
  const {term, lines, markers, resize, calls} = wrappedFixture();
  lines[1].isWrapped = false;
  resizeWithSelection(term, resize);
  expect(calls).toEqual([]);
  expect(markers.map((marker) => marker.disposeCount)).toEqual([0, 0, 0]);
});

test('partial marker registration still fits and releases the first marker', () => {
  const {term, resize, calls, markers} = wrappedFixture();
  term.registerMarker = (offset) => (offset === -6 ? markers[0] : undefined);
  resizeWithSelection(term, resize);
  expect(term.rows).toBe(13);
  expect(calls).toEqual([]);
  expect(markers.map((marker) => marker.disposeCount)).toEqual([1, 0, 0]);
});

test('a failed fit releases markers for both wrapped rows', () => {
  const {term, markers} = wrappedFixture();
  expect(() =>
    resizeWithSelection(term, () => {
      throw new Error('wrapped fit failed');
    })
  ).toThrow('wrapped fit failed');
  expect(markers.map((marker) => marker.disposeCount)).toEqual([1, 1, 0]);
});

test('a wrapped selection length counts cells from a nonzero start', () => {
  const {term, range, lines, calls, markers, resize} = wrappedFixture();
  range.start.x = 2;
  range.end = {x: 2, y: 2};
  lines[1].text = '1234567';
  lines[2].text = '89';
  lines[2].isWrapped = true;
  const selected = '2345-123456789';
  term.selection = selected;
  term.select = (x, y, length) => {
    calls.push([x, y, length]);
    term.selection = selected;
  };
  resizeWithSelection(term, resize);
  expect(calls).toEqual([[2, 0, 14]]);
  expect(term.selection).toBe(selected);
  expect(markers.map((marker) => marker.disposeCount)).toEqual([1, 1, 1]);
});

function widenWrappedRange(f: WrappedFixture) {
  f.resize();
  f.term.cols = 12;
  f.lines[0].text = 'P12345-1';
  f.lines[1].isWrapped = false;
  f.lines[1].text = 'P12345-2';
  f.markers[1].line = -1;
}

test('a coalesced split and tab close can unwrap one complete selected record', () => {
  const f = wrappedFixture();
  resizeWithSelection(f.term, () => widenWrappedRange(f));
  expect(f.calls).toEqual([[0, 0, 8]]);
  expect(f.markers.map((marker) => marker.disposeCount)).toEqual([1, 1, 0]);
});

test('matching unwrapped text alone cannot identify a trimmed selection', () => {
  const f = wrappedFixture();
  resizeWithSelection(f.term, () => {
    widenWrappedRange(f);
    f.markers[0].line = -1;
  });
  expect(f.calls).toEqual([]);
});

test('do not restore a reflowed record when its surrounding text changed', () => {
  const f = wrappedFixture();
  resizeWithSelection(f.term, () => {
    widenWrappedRange(f);
    f.lines[0].text += 'more';
  });
  expect(f.calls).toEqual([]);
});

for (const wrapped of [false, true]) {
  test(`oversized scrollback skips synchronous selection tracking (wrapped=${wrapped})`, () => {
    const {term, buffer, range, resize, line} = fixture();
    buffer.length = 100_000;
    if (!wrapped) range.end.y = buffer.length - 1;
    let reads = 0;
    buffer.getLine = () => {
      reads++;
      return {...line, isWrapped: wrapped};
    };
    term.getSelection = () => {
      throw new Error('must not materialize unbounded text');
    };
    term.registerMarker = () => {
      throw new Error('must not allocate unbounded markers');
    };
    resizeWithSelection(term, resize);
    expect(term.cols).toBe(61);
    expect(reads).toBeLessThanOrEqual(1025);
  });
}

for (const length of [1024, 1025]) {
  test(`a selection inside a ${length}-row wrap chain respects the inclusive tracking limit`, () => {
    const {term, buffer, line, selected} = fixture();
    buffer.length = length;
    buffer.getLine = (row) => ({...line, isWrapped: row !== 0});
    let disposed = 0;
    term.registerMarker = (offset) => ({
      line: buffer.baseY + buffer.cursorY + offset,
      disposed: false,
      dispose: () => {
        disposed++;
      }
    });
    resizeWithSelection(term, () => {
      term.rows++;
      term.selection = '';
    });
    expect(term.selection).toBe(length === 1024 ? selected : '');
    expect(disposed).toBe(length === 1024 ? length : 0);
  });
}
