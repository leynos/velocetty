/**
 * @file Verify rapid-run orchestration, capture ports and presentation ordering.
 * Fake ports prove the hidden burst waits for fit, parser completion and
 * presentation, and that `persistTrial` writes its evidence without launching
 * Electron. The exercised collaborators are `rapid-surface.ts` and
 * `rapid-capture.ts`.
 */
import {expect, test} from 'bun:test';
import path from 'node:path';
import {z} from 'zod';
import type {Page} from 'playwright';
import {driveBurst, persistTrial} from '../runtime-smoke/rapid-run';
import {hideInExistingTab, restoreSurface, waitForReferencePresentation} from '../runtime-smoke/rapid-surface';
import {readCapture, screenBounds} from '../runtime-smoke/rapid-capture';

const bounds = {x: 13, y: 17, width: 480, height: 272};

test('the hidden burst arms fit before restoring and waits for fit and parser before presentation', async () => {
  const order: string[] = [];
  const ready = Promise.withResolvers<void>();
  const parser = Promise.withResolvers<void>();
  const run = driveBurst(
    {
      mode: 'hidden',
      now: () => order.length,
      stage: () => {},
      ports: {
        isActive: async () => {
          order.push('inactive');
          return false;
        },
        deliver: async () => {
          order.push('deliver');
        },
        fit: () => {
          order.push('arm');
          return ready.promise;
        },
        barrier: async () => {
          order.push('parser');
          parser.resolve();
        },
        present: async () => {
          order.push('present');
        }
      }
    },
    {referenceBounds: bounds, referenceOpacity: '1'},
    async () => {
      order.push('restore');
    }
  );
  await parser.promise;
  expect(order).toEqual(['inactive', 'deliver', 'inactive', 'arm', 'restore', 'parser']);
  ready.resolve();
  const result = await run;
  expect(result.deliveryActivity).toEqual({before: false, after: false});
  expect(order).toEqual(['inactive', 'deliver', 'inactive', 'arm', 'restore', 'parser', 'present']);
});

for (const activeAt of ['before', 'after']) {
  test(`an active pane ${activeAt} delivery fails the hidden trial`, async () => {
    let delivered = false;
    const unexpected = async () => {
      throw new Error(`Unexpected restore while active ${activeAt} the burst`);
    };
    const run = driveBurst(
      {
        mode: 'hidden',
        now: () => 0,
        stage: () => {},
        ports: {
          isActive: async () => delivered === (activeAt === 'after'),
          deliver: async () => {
            delivered = true;
          },
          fit: unexpected,
          barrier: unexpected,
          present: unexpected
        }
      },
      {referenceBounds: bounds, referenceOpacity: '1'},
      unexpected
    );
    await expect(run).rejects.toThrow(`Original pane was active ${activeAt} hidden delivery`);
    expect(delivered).toBe(activeAt === 'after');
  });
}

test('the recording sink receives each frame and the complete JSON report', async () => {
  const writes = new Map<string, string>();
  const report = {mode: 'visible', comparison: {imageMatch: true}};
  const result = await persistTrial(
    'trial',
    {
      writePng: async (name, bytes) => {
        writes.set(path.relative('trial', name), bytes.toString());
      },
      writeJson: async (name, json) => {
        writes.set(path.relative('trial', name), json);
      }
    },
    {
      report,
      blank: Buffer.from('blank'),
      reference: Buffer.from('reference'),
      start: Buffer.from('start'),
      observed: Buffer.from('observed')
    }
  );
  expect(result).toEqual(report);
  expect(Object.fromEntries(writes)).toEqual({
    'rapid-reference-start.png': 'blank',
    'rapid-reference.png': 'reference',
    'rapid-start.png': 'start',
    'rapid-observed.png': 'observed',
    'rapid-report.json': JSON.stringify(report, null, 2)
  });
});

test('the existing tab returns to its original bounds and opacity', async () => {
  const events: string[] = [];
  let active = true;
  let reads = 0;
  let opacityReads = 0;
  const pageDouble = {
    keyboard: {
      press: async (key: string) => {
        events.push(key);
        active = key === 'Control+1';
      }
    },
    evaluate: async () => ({
      active,
      get opacity() {
        opacityReads += 1;
        return opacityReads > 1 ? '1' : '0';
      }
    }),
    locator: (selector: string) =>
      selector === '.term_wrapper'
        ? {
            first: () => ({
              evaluate: async () => {
                events.push('fit');
              }
            })
          }
        : {boundingBox: async () => (++reads === 1 ? {...bounds, x: 0} : bounds)}
  };
  // SAFETY: this page supplies just the keyboard, fit and geometry operations used by the surface adapter.
  const page = z
    .custom<Page>(
      (value) =>
        z
          .object({evaluate: z.function(), locator: z.function(), keyboard: z.object({press: z.function()})})
          .safeParse(value).success
    )
    .parse(pageDouble);
  const restore = await hideInExistingTab(page);
  await restoreSurface(page, restore, 'hidden');
  await waitForReferencePresentation(page, bounds, '1');
  expect(events).toEqual(['Control+2', 'fit', 'Control+1']);
  expect(reads).toBe(2);
  expect(opacityReads).toBe(2);
});

test('capture and bounds use the original pane origin and preserve the display scale', async () => {
  const selectors: string[] = [];
  const image = Buffer.from('picture');
  const pageDouble = {
    evaluate: async () => 1.25,
    locator: (selector: string) => {
      selectors.push(selector);
      return {boundingBox: async () => bounds};
    },
    screenshot: async ({clip}: {clip: typeof bounds}) => {
      expect(clip).toEqual(bounds);
      return image;
    }
  };
  // SAFETY: the capture adapter reads only scale, bounds and the screenshot from this page.
  const page = z
    .custom<Page>(
      (value) =>
        z.object({evaluate: z.function(), locator: z.function(), screenshot: z.function()}).safeParse(value).success
    )
    .parse(pageDouble);
  const capture = await readCapture(page, async () => ({
    lines: [],
    columns: 80,
    rows: 24,
    buffer: 'normal' as const,
    cursor: [0, 0],
    scrollback: 0,
    writes: [],
    frames: [],
    font: 'monospace',
    scale: 1.25
  }));
  expect(capture.clipOrigin).toEqual({x: 13, y: 17});
  expect(capture.devicePixelRatio).toBe(1.25);
  expect(capture.image).toEqual(image);
  expect(await screenBounds(page)).toEqual(bounds);
  expect(selectors).toEqual(Array.from({length: 3}, () => '[data-e2e-restore-terminal="original"] .xterm-screen'));
});
