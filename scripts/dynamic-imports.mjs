/** @file Classify dynamic module loads for the package boundary check. */
import ts from 'typescript';

/**
 * Whether a call is a dynamic `import()`, with or without an import attribute.
 *
 * `import('x')` and `import('x', {with: {type: 'json'}})` both name their
 * module in the first argument; the two-argument form must not be skipped.
 */
const isDynamicImportCall = (node) =>
  ts.isCallExpression(node) &&
  node.arguments.length > 0 &&
  node.arguments.length <= 2 &&
  node.expression.kind === ts.SyntaxKind.ImportKeyword;

/** Whether a call is a single-argument `require('x')` from CommonJS. */
const isCommonJsRequireCall = (node) =>
  ts.isCallExpression(node) &&
  node.arguments.length === 1 &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === 'require';

export const extractDynamicImportSpecifier = (node, file) => {
  if (!isDynamicImportCall(node) && !isCommonJsRequireCall(node)) {
    return null;
  }

  const [firstArgument] = node.arguments;
  if (ts.isStringLiteralLike(firstArgument)) return firstArgument.text;
  if (!file.startsWith('lib/')) return null;
  if (isDecoratorImport(node, file)) return null;
  return '<computed renderer import>';
};

/** Only the validated file URL from the window snapshot is loaded at runtime. */
function isDecoratorImport(node, file) {
  if (file !== 'lib/utils/renderer-decorators.ts') return false;
  if (!isDynamicImportCall(node) || node.arguments.length !== 1) return false;
  return node.arguments[0].getText() === 'entry.url';
}
