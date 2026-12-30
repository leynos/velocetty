/** @file Reconcile reported negative controls with independent archived pixels. */
import {zoomTolerance} from '../replay/hidpi/qualification/inspect';
import {expect, test} from 'bun:test';
import {auditZoom, auditEnlargement} from '../replay/hidpi/qualification/control-audit';
import {auditTitle} from '../replay/hidpi/qualification/title-audit';
import {edgeStrength} from '../replay/hidpi/chrome-raster';

const image = (shade: number) => ({width: 16, height: 28, data: Buffer.alloc(16 * 28 * 4, shade)});
const reference = image(0);
for (let i = 0; i < reference.data.length; i += 8) reference.data[i] = 255;
const control = image(0);
const pane = {terminal: {x: 0, y: 0, width: 16, height: 28}, dpr: 1};

test('zoom counts must agree with both the returned and stale images', async () => {
  const repeat = {...reference, data: Buffer.from(reference.data)};
  repeat.data[0] = 0;
  const read = async (name: string) => {
    if (name === 'scale-4.png') return repeat;
    return name === 'scale-stale.png' ? control : reference;
  };
  const valid = {changed: 1, stale: 224};
  await auditZoom(read, valid, 1);
  // A forged step budget must not excuse one changed pixel on a stable display.
  await expect(auditZoom(read, valid, zoomTolerance({tolerance: 0}, {tolerance: 200}))).rejects.toThrow();
  await expect(auditZoom(read, {...valid, stale: 223}, 1)).rejects.toThrow('counts');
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

test('static deviations and dimensions must agree even without an enlarged image', async () => {
  const read = async (name: string) => (name === 'app-2.png' ? control : reference);
  const report = {physical: {width: 16, height: 28}, deviations: [0, 224], tolerance: 224, control: null};
  await expect(auditEnlargement(read, report, {})).rejects.toThrow('Unstable static frames');
  const stable = {...report, deviations: [0, 0], tolerance: 0};
  await auditEnlargement(async () => reference, stable, {});
  await expect(
    auditEnlargement(async () => image(0), {...stable, physical: {width: 8, height: 56}}, {})
  ).rejects.toThrow('dimensions');
  await expect(auditEnlargement(read, {...report, deviations: [0, 0], tolerance: 0}, {})).rejects.toThrow('differs');
  await expect(auditEnlargement(read, {...report, tolerance: 0}, {})).rejects.toThrow('differs');
});

test('one changed static pixel invalidates calibration before the enlarged control is read', async () => {
  const repeat = {...reference, data: Buffer.from(reference.data)};
  repeat.data[0] = 0;
  const read = async (name: string) => {
    if (name === 'enlarged.png') throw new Error('Unexpected enlarged image read');
    return name === 'app-1.png' ? repeat : reference;
  };
  const report = {
    physical: {width: 16, height: 28},
    deviations: [1, 0],
    tolerance: 1,
    control: {changed: 128, rejected: true}
  };
  await expect(auditEnlargement(read, report, pane)).rejects.toThrow('Unstable static frames');
});

test('the archived blur and enlargement must match the reported damage and edge strength', async () => {
  const damaged = image(0);
  for (let i = 0; i < damaged.data.length; i += 8) damaged.data[i] = 120;
  const read = async (name: string) => (name === 'title.png' ? reference : damaged);
  const blur = {changed: 224, strength: 120, accepted: false} as const;
  const title = {blur, enlarged: blur, edges: [255, 255, 255], tolerance: 0};
  await auditTitle(read, title, reference);
  // The submitted title and both damage claims agree with each other.
  // Changing only the independent reference must still invalidate that archive.
  const pinned = {...reference, data: Buffer.from(reference.data)};
  pinned.data[0] = 254;
  await expect(auditTitle(read, title, pinned)).rejects.toThrow('differs from pinned title');
  await expect(auditTitle(read, {...title, tolerance: 1}, reference)).rejects.toThrow('Unstable title crop');
  await auditTitle(read, {...title, enlarged: null}, reference);
  for (const file of ['blurred-title.png', 'enlarged-title.png']) {
    await expect(
      auditTitle(async (name) => (name === file ? reference : read(name)), title, reference)
    ).rejects.toThrow('differs');
  }
  await expect(auditTitle(read, {...title, blur: {...blur, strength: 125}}, reference)).rejects.toThrow('differs');
  await expect(auditTitle(read, {...title, enlarged: {...blur, changed: 1}}, reference)).rejects.toThrow('differs');
});

test('a blur below the calibrated edge floor remains rejected within pixel tolerance', async () => {
  const title = {width: 40, height: 40, data: Buffer.alloc(40 * 40 * 4)};
  for (let i = 0; i < title.data.length; i += 8) title.data[i] = 255;
  const blurred = {...title, data: Buffer.from(title.data)};
  blurred.data[0] = 120;
  const minimum = edgeStrength(title);
  const strength = edgeStrength(blurred);
  expect(strength).toBeLessThan(minimum);
  const read = async (name: string) => (name === 'title.png' ? title : blurred);
  await auditTitle(
    read,
    {
      edges: [minimum, minimum, minimum],
      tolerance: 1,
      blur: {changed: 1, strength, accepted: false},
      enlarged: null
    },
    title
  );
});
