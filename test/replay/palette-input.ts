/** @file Build the indexed colour fixture and its standalone variant with a cleanup suffix. */
export const image =
  '\x1B[?25l\x1B[2J\x1B[H\x1B[48;5;42m \x1B[1m \x1B[0;7;38;5;42m \x1B[0m \x1B[48;2;16;32;48m \x1B[0m';
export const reset = '\x1B]104;42\x07\x1B]110\x07\x1B]111\x07\x1B[0m\x1B[?25h';
export const frames = ['\x1B]4;42;#cc2233\x07', '\x1B]4;42;#2255cc\x1B\\'];

/** Example: paletteInput(1) pins the initial cells and one BEL and ST pair. */
export function paletteInput(passes: number) {
  return image + frames.join('').repeat(passes);
}

// Keep the animation digest independent of the cleanup performed by the driver.
/** Example: standaloneReplay(1) ends with default colours and a visible cursor. */
export function standaloneReplay(passes: number) {
  return paletteInput(passes) + reset;
}
