/** @file Extract static, dynamic, and CommonJS imports from TypeScript sources. */
import {readFileSync} from 'node:fs';
import ts from 'typescript';

type ImportEntry = {isTypeOnly: boolean; specifier: string};

const getScriptKind = (filePath: string) => (filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

const isStaticImportOrExport = (node: ts.Node): node is ts.ImportDeclaration | ts.ExportDeclaration =>
  (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && Boolean(node.moduleSpecifier);

const extractStaticImportSpecifier = (node: ts.Node): string | null => {
  if (!isStaticImportOrExport(node)) {
    return null;
  }

  const moduleSpecifier = node.moduleSpecifier;
  if (!moduleSpecifier || !ts.isStringLiteralLike(moduleSpecifier)) {
    return null;
  }

  return moduleSpecifier.text;
};

/** Whether an import clause binds anything that exists at runtime. */
const hasValueImportBinding = (clause: ts.ImportClause) => {
  if (clause.name !== undefined) {
    return true;
  }

  if (clause.namedBindings === undefined) {
    return false;
  }

  if (ts.isNamespaceImport(clause.namedBindings)) {
    return true;
  }

  return clause.namedBindings.elements.some((element) => !element.isTypeOnly);
};

/** Whether an export clause re-exports anything that exists at runtime. */
const hasValueExportBinding = (node: ts.ExportDeclaration) => {
  if (node.exportClause === undefined || ts.isNamespaceExport(node.exportClause)) {
    return true;
  }

  return node.exportClause.elements.some((element) => !element.isTypeOnly);
};

/**
 * Reports whether a static import or re-export is erased at compile time.
 *
 * `verbatimModuleSyntax` is off in every build here, so a clause that binds
 * only types is erased whether or not the clause itself says `type`:
 * `import type {A} from 'x'` and `import {type A} from 'x'` both disappear.
 * A mixed clause such as `import {type A, b} from 'x'` keeps a runtime import
 * for `b`, so only clauses with no value binding count as type-only.
 */
const isTypeOnlyStaticImportOrExport = (node: ts.Node) => {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    return clause !== undefined && (clause.isTypeOnly || !hasValueImportBinding(clause));
  }

  return ts.isExportDeclaration(node) && (node.isTypeOnly || !hasValueExportBinding(node));
};

/**
 * Whether a call is a dynamic `import()`, with or without an import attribute.
 *
 * `import('x')` and `import('x', {with: {type: 'json'}})` both name their
 * module in the first argument; the two-argument form must not be skipped.
 */
const isDynamicImportCall = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  node.arguments.length > 0 &&
  node.arguments.length <= 2 &&
  node.expression.kind === ts.SyntaxKind.ImportKeyword;

/** Whether a call is a single-argument `require('x')` from CommonJS. */
const isCommonJsRequireCall = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  node.arguments.length === 1 &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === 'require';

const extractDynamicImportSpecifier = (node: ts.Node): string | null => {
  if (!isDynamicImportCall(node) && !isCommonJsRequireCall(node)) {
    return null;
  }

  const firstArgument = node.arguments.at(0);
  if (!firstArgument || !ts.isStringLiteralLike(firstArgument)) {
    return null;
  }

  return firstArgument.text;
};

/** Records a specifier when the node named one, keeping its type-only flag. */
const pushSpecifierIfPresent = (imports: ImportEntry[], specifier: string | null, isTypeOnly = false) => {
  if (specifier !== null) {
    imports.push({isTypeOnly, specifier});
  }
};

/** Records the specifier of a static `import`/`export` declaration, if it names one. */
const handleImportExportNode = (node: ts.Node, imports: ImportEntry[]) => {
  const staticImportSpecifier = extractStaticImportSpecifier(node);
  pushSpecifierIfPresent(imports, staticImportSpecifier, isTypeOnlyStaticImportOrExport(node));
};

/** Records the specifier of a dynamic `import()` call, if it names one. */
const handleCallExpressionNode = (node: ts.Node, imports: ImportEntry[]) => {
  const dynamicImportSpecifier = extractDynamicImportSpecifier(node);
  pushSpecifierIfPresent(imports, dynamicImportSpecifier);
};

/**
 * Extract imports from one source without consulting process arguments.
 *
 * @example
 * readBoundaryImports('source.ts')
 * // [{isTypeOnly: true, specifier: '@shared/types'}]
 */
export const readBoundaryImports = (filePath: string): ImportEntry[] => {
  const source = readFileSync(filePath, 'utf8');
  const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, getScriptKind(filePath));
  const imports: ImportEntry[] = [];

  const visit = (node: ts.Node) => {
    handleImportExportNode(node, imports);
    handleCallExpressionNode(node, imports);
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return imports;
};
