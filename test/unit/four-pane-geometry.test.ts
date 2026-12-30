/**
 * @file Protect the four-pane screenshot crop and inset rules.
 * These pure geometry examples guard the CSS-pixel rectangles consumed by
 * interaction.ts and observe.ts without launching Electron.
 */
import {expect, test} from 'bun:test';
import {cropDashboardBanner, insetCaptureArea} from '../replay/four-pane/geometry';

test('dashboard crop follows row nine and filters cells outside the splitter edge', () => {
  expect(cropDashboardBanner({x: 10, y: 20, width: 1000, height: 400}, 20, 100, [0, 78, 79, 80, 99])).toEqual({
    area: {x: 10, y: 200, width: 800, height: 20},
    progressCells: [0, 78, 79]
  });
});

test('pane evidence inset removes one CSS pixel from all four edges', () => {
  expect(insetCaptureArea({x: 10.5, y: 20.25, width: 100, height: 40})).toEqual({
    x: 11.5,
    y: 21.25,
    width: 98,
    height: 38
  });
});
