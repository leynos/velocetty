/**
 * @file Share renderer resolution rules with the esbuild pipeline.
 * The bundler uses rendererExternalRequireMap to map renderer requires to
 * packaged files. The xterm-package-family test keeps bundled terminal imports out.
 */

export const rendererExternalRequireMap = {
  'color-convert': './node_modules/color-convert/index.js',
  'color-string': './node_modules/color-string/index.js',
  columnify: './node_modules/columnify/columnify.js',
  lodash: './node_modules/lodash/lodash.js',
  ms: './node_modules/ms/index.js',
  'normalize-url': './node_modules/normalize-url/index.js',
  'parse-url': './node_modules/parse-url/dist/index.js',
  'php-escape-shell': './node_modules/php-escape-shell/php-escape-shell.js',
  'react-dom': 'react-dom',
  'react-dom/client': 'react-dom/client',
  'react-redux': 'react-redux',
  react: 'react',
  'react/jsx-runtime': 'react/jsx-runtime',
  'react/jsx-dev-runtime': 'react/jsx-dev-runtime',
  'redux-thunk': 'redux-thunk',
  redux: 'redux',
  reselect: './node_modules/reselect/lib/index.js',
  'seamless-immutable': './node_modules/seamless-immutable/src/seamless-immutable.js',
  stylis: './node_modules/stylis/stylis.js',
  args: './node_modules/args/lib/index.js',
  mousetrap: './node_modules/mousetrap/mousetrap.js',
  open: './node_modules/open/index.js',
  electron: 'electron',
  '@electron/remote': '@electron/remote'
} as const;

export type RendererExternalModule = keyof typeof rendererExternalRequireMap;

// `.js.map` requests are sidecar source maps we do not ship at runtime, and
// `spawn-sync` is blocked in the renderer by the IPC child-process shim.
export const ignoredImportPatterns = [/.*\.js\.map$/i, /^spawn-sync$/i] as const;
