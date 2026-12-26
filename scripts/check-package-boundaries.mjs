#!/usr/bin/env bun
/** @file Enforces one-way imports across frontend, backend, and shared layers. */
import {lstatSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {readBoundaryImports} from './boundary-import-parser.ts';
import {cacheLinkedSources} from './boundary-source-cache.ts';

const sourceExtensions = new Set(['.ts', '.tsx', '.mts', '.cts']);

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

const toNormalizedRelativePath = (rootDir, filePath) => path.relative(rootDir, filePath).replaceAll('\\', '/');

const isAllowedImportException = (rootDir, filePath, importSpecifier) =>
  allowedImportExceptions.has(`${toNormalizedRelativePath(rootDir, filePath)}|${importSpecifier}`);

const isSourceFile = (filePath) => sourceExtensions.has(path.extname(filePath));

// Bind mounts can expose another path without changing a file's link count.
const physicalIdentity = (filePath) => {
  const {dev, ino} = lstatSync(filePath, {bigint: true});
  return `${dev}:${ino}`;
};

const createImportReader = (identityOf, onParse) =>
  cacheLinkedSources(
    (filePath) => {
      onParse?.(filePath);
      return readBoundaryImports(filePath);
    },
    {identityOf}
  );

// A configured root can itself cross a link, for example when frontend
// points elsewhere and the layer starts at frontend/src.
const isPhysicalDirectory = (directoryPath) =>
  lstatSync(directoryPath, {throwIfNoEntry: false})?.isDirectory() === true;

const isPhysicalRoot = (rootDir, root) => {
  let directory = rootDir;
  for (const segment of root.split('/')) {
    directory = path.join(directory, segment);
    if (!isPhysicalDirectory(directory)) {
      return false;
    }
  }
  return true;
};

/** Walk checked-in sources only. Directory entries never follow links. */
function* collectFiles(directoryPath) {
  for (const entry of readdirSync(directoryPath, {withFileTypes: true})) {
    const fullPath = path.join(directoryPath, entry.name);
    if (entry.isDirectory()) {
      yield* collectFiles(fullPath);
    } else if (entry.isFile() && isSourceFile(fullPath)) {
      yield fullPath;
    }
  }
}

const getLayerForFile = (rootDir, filePath) => {
  const relativePath = path.relative(rootDir, filePath).replaceAll('\\', '/');

  for (const [layerName, roots] of Object.entries(layerDefinitions)) {
    if (roots.some((root) => relativePath.startsWith(`${root}/`))) {
      return layerName;
    }
  }

  return null;
};

const resolvesToDisallowedRoot = (rootDir, fromFile, importSpecifier, disallowedRoots) => {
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
const isAppSharedRuntimeImport = (rootDir, filePath, importSpecifier, isTypeOnly) =>
  toNormalizedRelativePath(rootDir, filePath).startsWith('app/') &&
  !isTypeOnly &&
  isDisallowedAliasSpecifier(importSpecifier, ['@shared/']);

const isDisallowedLayerImport = ({rootDir, filePath, importSpecifier, isTypeOnly, rules}) =>
  [
    isDisallowedAliasSpecifier(importSpecifier, rules.disallowedAliases),
    resolvesToDisallowedRoot(rootDir, filePath, importSpecifier, rules.disallowedRoots),
    isBareDisallowedRootSpecifier(importSpecifier, rules.disallowedRoots),
    isAppSharedRuntimeImport(rootDir, filePath, importSpecifier, isTypeOnly)
  ].some(Boolean);

const getImportViolation = ({rootDir, filePath, layer, rules, importEntry}) => {
  const {isTypeOnly, specifier: importSpecifier} = importEntry;
  const relativePath = toNormalizedRelativePath(rootDir, filePath);
  const dispatcherViolation = findDispatcherViolation(relativePath, importSpecifier, isTypeOnly);
  if (dispatcherViolation) {
    return {file: relativePath, importSpecifier, layer: dispatcherViolation};
  }

  if (isAllowedImportException(rootDir, filePath, importSpecifier)) {
    return null;
  }

  const sharedRuntimeViolation = isAppSharedRuntimeImport(rootDir, filePath, importSpecifier, isTypeOnly);
  if (!isDisallowedLayerImport({rootDir, filePath, importSpecifier, isTypeOnly, rules})) {
    return null;
  }

  return {
    file: path.relative(rootDir, filePath),
    importSpecifier,
    layer,
    reason: sharedRuntimeViolation ? 'runtime `@shared/*` import in app/' : null
  };
};

const collectFileViolations = (rootDir, filePath, readImports) => {
  const layer = getLayerForFile(rootDir, filePath);
  if (!layer) {
    return [];
  }

  const rules = layerRules[layer];
  return readImports(filePath).flatMap((importEntry) => {
    const violation = getImportViolation({rootDir, filePath, layer, rules, importEntry});
    return violation ? [violation] : [];
  });
};

const collectRootViolations = (rootDir, root, readImports) => {
  if (!isPhysicalRoot(rootDir, root)) {
    return [];
  }

  return [...collectFiles(path.resolve(rootDir, root))].flatMap((filePath) =>
    collectFileViolations(rootDir, filePath, readImports)
  );
};

/** Check each configured source path and return its import violations. */
export const checkPackageBoundaries = ({rootDir, identityOf = physicalIdentity, onParse}) => {
  const readImports = createImportReader(identityOf, onParse);
  return Object.values(layerDefinitions).flatMap((roots) =>
    roots.flatMap((root) => collectRootViolations(rootDir, root, readImports))
  );
};

/** Keep literal escapes distinct from invisible characters in each record. */
const diagnosticField = (value) =>
  value.replaceAll(/[\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, (character) =>
    character === '\\' ? String.raw`\\` : `\\u{${character.codePointAt(0).toString(16)}}`
  );

const main = (args = process.argv.slice(2)) => {
  const onParse = args.includes('--trace-parses') ? () => console.log('Parsing boundary source') : undefined;
  const violations = checkPackageBoundaries({rootDir: process.cwd(), onParse});

  if (violations.length > 0) {
    console.error('Package boundary violations found:');
    for (const violation of violations) {
      const suffix = violation.reason === null ? '' : ` (${violation.reason})`;
      console.error(
        `- [${violation.layer}] ${diagnosticField(violation.file)}: ${diagnosticField(violation.importSpecifier)}${suffix}`
      );
    }
    process.exitCode = 1;
    return;
  }

  console.log('Package boundary check passed.');
};

if (import.meta.main) main();
