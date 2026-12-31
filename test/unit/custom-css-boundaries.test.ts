/**
 * @file Guard the custom CSS policy boundary required by the hardening plan.
 *
 * Pure modules can depend on one another. The reporter alone can also refer
 * to shared types. Electron and the configuration root stay outside this graph.
 */
import {expect, test} from 'bun:test';
import {readdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';

const directory = path.resolve(import.meta.dir, '../../app/config/custom-css');
const reporter = 'advisory-reporter.ts';

function isPureSibling(name: string) {
  if (!/^\.\/[\w-]+(?:\.ts)?$/u.test(name)) return false;
  return name !== './advisory-reporter' && name !== './advisory-reporter.ts';
}

function isSharedType(node: ts.ImportDeclaration | ts.ExportDeclaration, name: string) {
  const typeOnly = ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly : node.isTypeOnly;
  return typeOnly && name.startsWith('@shared/');
}

function forbiddenSpecifier(file: string, node: ts.ImportDeclaration | ts.ExportDeclaration) {
  const specifier = node.moduleSpecifier;
  if (!specifier || !ts.isStringLiteral(specifier)) return;
  const name = specifier.text;
  if (isPureSibling(name)) return;
  if (file === reporter && isSharedType(node, name)) return;
  return name;
}

function loadsModule(node: ts.Node) {
  if (!ts.isCallExpression(node)) return false;
  if (node.expression.kind === ts.SyntaxKind.ImportKeyword) return true;
  return ts.isIdentifier(node.expression) && node.expression.text === 'require';
}

function forbiddenImports(file: string, source: string) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const forbidden: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const name = forbiddenSpecifier(file, node);
      if (name !== undefined) forbidden.push(name);
    }
    if (loadsModule(node) || ts.isExternalModuleReference(node)) forbidden.push(node.getText(tree));
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return forbidden;
}

test('custom CSS imports stay inside the pure modules', async () => {
  const entries = await readdir(directory);
  const files = entries.filter((file) => file.endsWith('.ts'));
  expect(files).toContain('advisory-policy.ts');
  expect(files).toContain(reporter);
  await Promise.all(
    files.map(async (file) => {
      const source = await readFile(path.join(directory, file), 'utf8');
      expect(forbiddenImports(file, source)).toEqual([]);
    })
  );
});

test('the boundary distinguishes shared types from native calls and re-exports', () => {
  const source = "import type {Id} from '@shared/id'; export {x} from '../root'; import('electron');";
  expect(forbiddenImports(reporter, source)).toEqual(['../root', "import('electron')"]);
  expect(forbiddenImports('advisory-policy.ts', source)).toEqual(['@shared/id', '../root', "import('electron')"]);
});
