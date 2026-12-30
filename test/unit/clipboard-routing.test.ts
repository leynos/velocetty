/** @file Check that a paste never reads text from a second clipboard snapshot. */
import {describe, expect, spyOn, test} from 'bun:test';

import {copyText, readPastePayload} from '../../lib/utils/clipboard-routing';

/** Runs `body` with `console.warn` captured so expected logs stay quiet. */
const capturingWarnings = async (body: (warnings: unknown[][]) => Promise<void>) => {
  const warnings: unknown[][] = [];
  const warnSpy = spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    warnings.push(args);
  });

  try {
    await body(warnings);
  } finally {
    warnSpy.mockRestore();
  }
};

describe('readPastePayload', () => {
  for (const reply of ["'/tmp/a b.txt'", 'plain', null, '']) {
    test(`uses only the checked reply ${reply}`, async () => {
      expect(await readPastePayload({readFileArguments: async () => reply})).toBe(reply ?? '');
    });
  }
  test('refuses rejected reads without logging clipboard data', async () => {
    await capturingWarnings(async (warnings) => {
      expect(
        await readPastePayload({
          readFileArguments: async () => {
            throw new Error('private');
          }
        })
      ).toBe('');
      expect(warnings).toEqual([['Failed to read copied files from the clipboard.', {category: 'Error'}]]);
    });
  });
});

describe('copyText', () => {
  test('writes the selection through the supplied port', async () => {
    const written: string[] = [];

    await copyText(async (text) => {
      written.push(text);
    }, 'selection');

    expect(written).toEqual(['selection']);
  });

  test('warns instead of rejecting when the write fails', async () => {
    await capturingWarnings(async (warnings) => {
      await copyText(async () => {
        throw new Error('ipc unavailable');
      }, 'selection');

      expect(warnings).toEqual([['Failed to copy the selection to the clipboard.', {category: 'Error'}]]);
    });
  });
});
