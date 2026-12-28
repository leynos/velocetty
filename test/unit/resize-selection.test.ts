/** @file Check synchronous selection preservation around pane fitting without an Electron process. */
import {expect, test} from 'bun:test';
import {resizeWithSelection} from '../../lib/utils/resize-selection';

function fixture() {
  const range = {start: {x: 2, y: 27}, end: {x: 5, y: 27}};
  const line = {
    text: 'a 界e\u0301!',
    isWrapped: false,
    translateToString: (_trim: boolean, start?: number, end?: number) =>
      start === 2 && end === 5 ? '界e\u0301' : line.text
  };
  const next = {...line};
  const buffer = {
    type: 'normal',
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
  const selected = '界e\u0301';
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
  expect(calls).toEqual([[2, 27, 3]]);
  expect(term.selection).toBe(selected);
  expect(marker.disposed).toBe(true);
});

type ChangeSet = Record<string, (f: ReturnType<typeof fixture>) => void>;
const ambiguous = {
  'changed line': ({line}) => {
    line.text = 'x 界e\u0301!';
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
  'moved line': ({marker}) => {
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
  'multiple lines': ({range}) => {
    range.end.y++;
  },
  'wrapped line': ({line}) => {
    line.isWrapped = true;
  },
  'wrapped continuation': ({next}) => {
    next.isWrapped = true;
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
