/**
 * @file Bun plugin to handle CSS Module imports during testing.
 * Returns an identity mapping where class names map to themselves.
 */
import type {BunPlugin} from 'bun';
import {plugin} from 'bun';

/**
 * Parses CSS content to extract class names.
 *
 * @param css - The CSS content to parse.
 * @returns Array of class names found in the CSS.
 */
const extractClassNames = (css: string): string[] => {
  const classNames: string[] = [];
  // Match CSS class selectors (e.g., .className, .class-name, .class_name)
  const classRegex = /\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g;
  for (const match of css.matchAll(classRegex)) {
    const className = match.at(1);
    if (className !== undefined) classNames.push(className);
  }
  return [...new Set(classNames)]; // Remove duplicates
};

/**
 * Bun plugin for handling CSS Module imports in tests.
 *
 * @example
 * ```ts
 * // The plugin self-registers on import
 * import './css-modules-plugin';
 * ```
 */
const cssModulesPlugin: BunPlugin = {
  name: 'css-modules',
  setup(build) {
    build.onLoad({filter: /\.module\.css$/}, async (args) => {
      const css = await Bun.file(args.path).text();
      const classNames = extractClassNames(css);

      // Build an object where each class name maps to itself (identity mapping for tests)
      const classMap = Object.fromEntries(classNames.map((name) => [name, name]));

      return {
        exports: {
          default: classMap,
          ...classMap
        },
        loader: 'object'
      };
    });
  }
};

// Register the plugin with Bun. `plugin` reports whatever `setup` returned,
// and Bun's declaration admits a promise, so the result is checked rather than
// discarded: this suite's preload cannot continue on a half-registered plugin.
const registration: void | Promise<void> = plugin(cssModulesPlugin);
if (registration) {
  throw new Error('The CSS modules test plugin must register synchronously.');
}

export default cssModulesPlugin;
