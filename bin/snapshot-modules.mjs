/** @file Package entrypoints linked into the Electron V8 startup snapshot. */
export const snapshotRuntimeModules = [
  'color-convert',
  'color-string',
  'columnify',
  'lodash',
  'ms',
  'normalize-url',
  'parse-url',
  'php-escape-shell',
  'redux-thunk',
  'redux',
  'reselect',
  'seamless-immutable',
  'stylis'
];

export const snapshotOptionalModules = ['args', 'mousetrap', 'open', 'react-dom', 'react-redux', 'react'];
