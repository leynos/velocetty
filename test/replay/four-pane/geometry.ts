/**
 * @file Define CSS-pixel crops used by the four-pane evidence capture.
 * Pure geometry keeps splitter clipping and border insets testable without a
 * browser; interaction.ts and observe.ts apply these rectangles to screenshots.
 */
export type CssRectangle = Readonly<{x: number; y: number; width: number; height: number}>;

export type DashboardBannerCrop = Readonly<{
  area: CssRectangle;
  progressCells: readonly number[];
}>;

const dashboardBannerRow = 9;
// The rightmost fifth may retain stale paint during a splitter resize.
const visibleColumnFraction = 0.8;
const captureInsetPx = 1;

/** Example: cropDashboardBanner keeps progress cells that fit inside the 80% pane crop. */
export function cropDashboardBanner(
  screen: CssRectangle,
  rows: number,
  columns: number,
  progressCells: readonly number[]
): DashboardBannerCrop {
  const rowHeight = screen.height / rows;
  const visibleColumns = columns * visibleColumnFraction;
  return {
    area: {
      x: screen.x,
      y: screen.y + rowHeight * dashboardBannerRow,
      width: screen.width * visibleColumnFraction,
      height: rowHeight
    },
    progressCells: progressCells.filter((column) => column + 1 <= visibleColumns)
  };
}

/** Example: insetCaptureArea trims one CSS pixel from each edge of a pane rectangle. */
export function insetCaptureArea(rectangle: CssRectangle): CssRectangle {
  return {
    x: rectangle.x + captureInsetPx,
    y: rectangle.y + captureInsetPx,
    width: rectangle.width - captureInsetPx * 2,
    height: rectangle.height - captureInsetPx * 2
  };
}
