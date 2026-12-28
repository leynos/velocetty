#!/usr/bin/env bun
/** @file Enforces one-way imports across frontend, backend, and shared layers. */
import {readdirSync, readFileSync, statSync} from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {findNativePackages, isPrivilegedRendererImport} from './native-packages.mjs';

const rootDir = process.cwd();
const sourceExtensions = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const nativePackages = findNativePackages(rootDir);

const layerDefinitions = {
  frontend: ['frontend/src', 'lib'],
  backend: ['backend/src', 'app'],
  shared: ['shared/src']
};

const layerRules = {
  frontend: {
    disallowedAliases: ['@backend/'],
    disallowedRoots: ['backend', 'app']
  },
  backend: {
    disallowedAliases: ['@frontend/'],
    disallowedRoots: ['frontend', 'lib']
  },
  shared: {
    disallowedAliases: ['@frontend/', '@backend/'],
    disallowedRoots: ['frontend', 'backend', 'lib', 'app']
  }
};

const allowedImportExceptions = new Set(['lib/components/term.tsx|../../app/utils/renderer-utils']);

/**
 * Extra rules inside the frontend layer for the command dispatcher.
 *
 * The dispatcher's core must stay a pure interpreter: if it could reach React,
 * Redux, Ajv, the transport, the context-key service, Hyper typings, or a DOM
 * event type, the proof in `policy/invocation-machine.dfy` would stop describing
 * the code that actually runs. Adapters and inbound adapters are where those
 * dependencies belong, so only the core is constrained.
 */
const dispatcherCorePrefix = 'lib/command-dispatch/';
const dispatcherSubLayers = ['adapters/', 'inbound/'];
// The composition root is where the real infrastructure is supposed to meet
// the core; constraining it would leave nothing able to wire the adapters in.
const dispatcherCompositionRoots = new Set(['lib/command-dispatch/compose.ts']);

const dispatcherCoreForbidden = [
  {
    label: 'React',
    matches: (specifier) => specifier === 'react' || specifier.startsWith('react/') || specifier === 'react-dom'
  },
  {
    label: 'Redux',
    matches: (specifier) => specifier === 'redux' || specifier.startsWith('redux/') || specifier === 'react-redux'
  },
  {label: 'Ajv', matches: (specifier) => specifier === 'ajv' || specifier.startsWith('ajv/')},
  {label: 'the transport', matches: (specifier) => specifier.includes('/transport') || specifier.endsWith('transport')},
  {label: 'the context-key service', matches: (specifier) => specifier === '../context-key-service'},
  {label: 'Hyper typings', matches: (specifier) => specifier.includes('typings/hyper')},
  {label: 'the renderer command registry', matches: (specifier) => specifier === '../command-registry'}
];

const isDispatcherCoreFile = (relativePath) =>
  relativePath.startsWith(dispatcherCorePrefix) &&
  relativePath.endsWith('.ts') &&
  !dispatcherCompositionRoots.has(relativePath) &&
  !dispatcherSubLayers.some((subLayer) => relativePath.startsWith(`${dispatcherCorePrefix}${subLayer}`));

const findDispatcherViolation = (relativePath, importSpecifier, isTypeOnly) => {
  if (!isDispatcherCoreFile(relativePath)) {
    return null;
  }

  const forbidden = dispatcherCoreForbidden.find((rule) => rule.matches(importSpecifier));
  if (forbidden) {
    return `the dispatcher core must not import ${forbidden.label}`;
  }

  // The policy module is the proved core and must be a leaf: it imports nothing
  // at all, so the Dafny model has no unmodelled dependencies. A type-only
  // import is still an import for that purpose.
  if (relativePath.startsWith(`${dispatcherCorePrefix}policy/`)) {
    return `the policy module must import nothing${isTypeOnly ? ' (even a type)' : ''}`;
  }

  return null;
};

const toNormalizedRelativePath = (filePath) => path.relative(rootDir, filePath).replaceAll('\\', '/');

const isAllowedImportException = (filePath, importSpecifier) =>
  allowedImportExceptions.has(`${toNormalizedRelativePath(filePath)}|${importSpecifier}`);

const isSourceFile = (filePath) => sourceExtensions.has(path.extname(filePath));

const getScriptKind = (filePath) => {
  if (filePath.endsWith('.jsx')) {
    return ts.ScriptKind.JSX;
  }

  if (['.js', '.mjs', '.cjs'].includes(path.extname(filePath))) {
    return ts.ScriptKind.JS;
  }

  if (filePath.endsWith('.tsx')) {
    return ts.ScriptKind.TSX;
  }

  if (filePath.endsWith('.mts')) {
    return ts.ScriptKind.MTS;
  }

  if (filePath.endsWith('.cts')) {
    return ts.ScriptKind.CTS;
  }

  return ts.ScriptKind.TS;
};

const isStaticImportOrExport = (node) =>
  (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && Boolean(node.moduleSpecifier);

const extractStaticImportSpecifier = (node) => {
  if (!isStaticImportOrExport(node)) {
    return null;
  }

  if (!ts.isStringLiteralLike(node.moduleSpecifier)) {
    return null;
  }

  return node.moduleSpecifier.text;
};

/** Whether an import clause binds anything that exists at runtime. */
const hasValueImportBinding = (clause) => {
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
const hasValueExportBinding = (node) => {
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
const isTypeOnlyStaticImportOrExport = (node) => {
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

const extractDynamicImportSpecifier = (node) => {
  if (!isDynamicImportCall(node) && !isCommonJsRequireCall(node)) {
    return null;
  }

  const [firstArgument] = node.arguments;
  if (!ts.isStringLiteralLike(firstArgument)) {
    return null;
  }

  return firstArgument.text;
};

/**
 * Records a specifier when the node named one, keeping its type-only flag.
 *
 * Extraction returns `null` for calls and declarations that name no module, so
 * this is the single place that decides whether there is anything to record.
 */
const pushSpecifierIfPresent = (imports, specifier, isTypeOnly = false) => {
  if (specifier !== null) {
    imports.push({isTypeOnly, specifier});
  }
};

/** Records the specifier of a static `import`/`export` declaration, if it names one. */
const handleImportExportNode = (node, imports) => {
  const staticImportSpecifier = extractStaticImportSpecifier(node);
  pushSpecifierIfPresent(imports, staticImportSpecifier, isTypeOnlyStaticImportOrExport(node));
};

/** Records the specifier of a dynamic `import()` call, if it names one. */
const handleCallExpressionNode = (node, imports) => {
  const dynamicImportSpecifier = extractDynamicImportSpecifier(node);
  pushSpecifierIfPresent(imports, dynamicImportSpecifier);
};

const readImports = (filePath) => {
  const source = readFileSync(filePath, 'utf8');
  const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, getScriptKind(filePath));
  const imports = [];

  const visit = (node) => {
    handleImportExportNode(node, imports);
    handleCallExpressionNode(node, imports);

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  return imports;
};

const collectFiles = (directoryPath, output = []) => {
  const directoryStats = statSync(directoryPath, {throwIfNoEntry: false});
  if (!directoryStats || !directoryStats.isDirectory()) {
    return output;
  }

  for (const entry of readdirSync(directoryPath)) {
    const fullPath = path.resolve(directoryPath, entry);
    const entryStats = statSync(fullPath, {throwIfNoEntry: false});
    if (!entryStats) {
      continue;
    }

    if (entryStats.isDirectory()) {
      collectFiles(fullPath, output);
      continue;
    }

    if (isSourceFile(fullPath)) {
      output.push(fullPath);
    }
  }

  return output;
};

const getLayerForFile = (filePath) => {
  const relativePath = path.relative(rootDir, filePath).replaceAll('\\', '/');

  for (const [layerName, roots] of Object.entries(layerDefinitions)) {
    if (roots.some((root) => relativePath.startsWith(`${root}/`))) {
      return layerName;
    }
  }

  return null;
};

const resolvesToDisallowedRoot = (fromFile, importSpecifier, disallowedRoots) => {
  if (!importSpecifier.startsWith('.')) {
    return false;
  }

  const candidate = path.resolve(path.dirname(fromFile), importSpecifier).replaceAll('\\', '/');
  const relativeCandidate = path.relative(rootDir, candidate).replaceAll('\\', '/');

  return disallowedRoots.some((root) => relativeCandidate.startsWith(`${root}/`) || relativeCandidate === root);
};

const isNonBareImport = (specifier) => {
  const isRelativePath = specifier.startsWith('.');
  const isScopedPackage = specifier.startsWith('@');
  const isProtocolImport = specifier.includes(':');

  return isRelativePath || isScopedPackage || isProtocolImport;
};

const isBareDisallowedRootSpecifier = (importSpecifier, disallowedRoots) => {
  if (isNonBareImport(importSpecifier)) {
    return false;
  }

  return disallowedRoots.some((root) => importSpecifier === root || importSpecifier.startsWith(`${root}/`));
};

/** Whether a specifier is, or sits under, one of the forbidden aliases. */
const isDisallowedAliasSpecifier = (importSpecifier, disallowedAliases) =>
  disallowedAliases.some((aliasPrefix) => {
    const aliasRoot = aliasPrefix.endsWith('/') ? aliasPrefix.slice(0, -1) : aliasPrefix;
    return importSpecifier === aliasRoot || importSpecifier.startsWith(aliasPrefix);
  });

/**
 * `app/` is compiled by `tsgo` into `dist/app`, where the `@shared/*` alias
 * has no runtime counterpart, so a value import type-checks and then throws
 * `MODULE_NOT_FOUND` in the packaged application. Only `tsgo`-compiled app
 * code is affected; the renderer and CLI bundles alias `@shared` themselves.
 */
const isAppSharedRuntimeImport = (filePath, importSpecifier, isTypeOnly) =>
  toNormalizedRelativePath(filePath).startsWith('app/') &&
  !isTypeOnly &&
  isDisallowedAliasSpecifier(importSpecifier, ['@shared/']);

const violations = [];

for (const roots of Object.values(layerDefinitions)) {
  for (const root of roots) {
    for (const filePath of collectFiles(path.resolve(rootDir, root))) {
      const layer = getLayerForFile(filePath);
      if (!layer) {
        continue;
      }

      const rules = layerRules[layer];
      const relativePath = toNormalizedRelativePath(filePath);
      for (const {isTypeOnly, specifier: importSpecifier} of readImports(filePath)) {
        if (relativePath.startsWith('lib/') && isPrivilegedRendererImport(importSpecifier, nativePackages)) {
          violations.push({file: relativePath, importSpecifier, layer, reason: 'privileged renderer import'});
          continue;
        }
        const dispatcherViolation = findDispatcherViolation(relativePath, importSpecifier, isTypeOnly);
        if (dispatcherViolation) {
          violations.push({
            file: relativePath,
            importSpecifier,
            layer: dispatcherViolation
          });
          continue;
        }

        if (isAllowedImportException(filePath, importSpecifier)) {
          continue;
        }

        const aliasViolation = isDisallowedAliasSpecifier(importSpecifier, rules.disallowedAliases);
        const relativeViolation = resolvesToDisallowedRoot(filePath, importSpecifier, rules.disallowedRoots);
        const bareRootViolation = isBareDisallowedRootSpecifier(importSpecifier, rules.disallowedRoots);
        const sharedRuntimeViolation = isAppSharedRuntimeImport(filePath, importSpecifier, isTypeOnly);

        if (aliasViolation || relativeViolation || bareRootViolation || sharedRuntimeViolation) {
          violations.push({
            file: path.relative(rootDir, filePath),
            importSpecifier,
            layer,
            reason: sharedRuntimeViolation ? 'runtime `@shared/*` import in app/' : null
          });
        }
      }
    }
  }
}

if (violations.length > 0) {
  console.error('Package boundary violations found:');
  for (const violation of violations) {
    const suffix = violation.reason === null ? '' : ` (${violation.reason})`;
    console.error(`- [${violation.layer}] ${violation.file}: ${violation.importSpecifier}${suffix}`);
  }
  process.exit(1);
}

console.log('Package boundary check passed.');
