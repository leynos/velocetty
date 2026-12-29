/** @file Reconcile reported negative controls with independent archived pixels. */
import {expect, test} from 'bun:test';
import {auditZoom, auditEnlargement} from '../replay/hidpi/qualification/control-audit';

const image = (shade: number) => ({width: 16, height: 28, data: Buffer.alloc(16 * 28 * 4, shade)});
const reference = image(0);
for (let i = 0; i < reference.data.length; i += 8) reference.data[i] = 255;
const control = image(0);
const pane = {terminal: {x: 0, y: 0, width: 16, height: 28}, dpr: 1};

test('zoom counts must agree with both the returned and stale images', async () => {
  const read = async (name: string) => (name === 'scale-stale.png' ? control : reference);
  const valid = {changed: 0, stale: 224};
  await auditZoom(read, valid, 0);
  await expect(auditZoom(read, {...valid, stale: 223}, 0)).rejects.toThrow('counts');
  await expect(auditZoom(async () => reference, valid, 0)).rejects.toThrow('stale');
});

test('a false enlargement count or an unchanged native frame fails the audit', async () => {
  const read = async (name: string) => (name === 'enlarged.png' ? control : reference);
  const report = {
    physical: {width: 16, height: 28},
    deviations: [0, 0],
    tolerance: 0,
    control: {changed: 128, rejected: true}
  };
  await auditEnlargement(read, report, pane);
  await expect(auditEnlargement(read, {...report, control: {changed: 1, rejected: true}}, pane)).rejects.toThrow(
    'differs'
  );
  await expect(auditEnlargement(async () => reference, report, pane)).rejects.toThrow('Invalid enlargement');
});
