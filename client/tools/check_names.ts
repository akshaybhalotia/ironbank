// This tool checks the two rules of Google's TypeScript guide that Oxlint does
// not check:
// - A class does not have private fields (#name).
// - Each name is in the case that the guide gives.
// The names of classes, interfaces, types and enums are UpperCamelCase.
// The names of functions, methods and parameters are lowerCamelCase.
// The name of a variable is lowerCamelCase or CONSTANT_CASE. If the variable
// holds a class or a component, its name can also be UpperCamelCase.
// No name starts or ends with an underscore.
// The tool does not check the names of properties. Many properties hold the
// names of fields in the JSON of the server and in the wire format.
//
// bin/lint runs this tool. The tool exits with the status 1 if it finds a
// problem.

import {readdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {API} from 'typescript/sync';
import {SyntaxKind, type Node} from 'typescript/ast';

const ROOTS = ['src', 'test', 'e2e', 'device', 'tools'];
const LOWER = /^[a-z][a-zA-Z0-9]*$/;
const UPPER = /^[A-Z][a-zA-Z0-9]*$/;
const CONSTANT = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

const TYPES = new Set<SyntaxKind>([
  SyntaxKind.ClassDeclaration,
  SyntaxKind.InterfaceDeclaration,
  SyntaxKind.TypeAliasDeclaration,
  SyntaxKind.EnumDeclaration,
]);
const FUNCTIONS = new Set<SyntaxKind>([
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.Parameter,
]);

/**
 * Find the problems in one file's source.
 *
 * @param path - The file's path, for the messages.
 * @param source - The file's text.
 * @param api - A TypeScript API session.
 * @returns One line for each problem: the path, the line and the problem.
 */
export function checkSource(path: string, source: string, api: API): string[] {
  const file = api.createSourceFile(path, source);
  /**
   * Find the line of a position in the source.
   *
   * @param pos - The position, as a character offset.
   * @returns The number of the line, from 1.
   */
  const lineOf = (pos: number): number =>
    source.slice(0, pos).split('\n').length;
  const out: string[] = [];
  /**
   * Check a node and all its child nodes, and add each problem to `out`.
   *
   * @param n - The node.
   */
  const visit = (n: Node): void => {
    if (n.kind === SyntaxKind.PrivateIdentifier) {
      out.push(`${path}:${lineOf(n.pos)} a private field (#name): use private`);
    }
    const name =
      'name' in n &&
      n.name &&
      typeof n.name === 'object' &&
      'kind' in n.name &&
      n.name.kind === SyntaxKind.Identifier &&
      'text' in n.name &&
      typeof n.name.text === 'string'
        ? n.name.text
        : null;
    if (name !== null) {
      const at = `${path}:${lineOf(n.pos)} ${name}`;
      if (TYPES.has(n.kind) && !UPPER.test(name)) {
        out.push(`${at}: a type's name is UpperCamelCase`);
      } else if (FUNCTIONS.has(n.kind) && !LOWER.test(name)) {
        out.push(`${at}: a function's or parameter's name is lowerCamelCase`);
      } else if (
        n.kind === SyntaxKind.VariableDeclaration &&
        !LOWER.test(name) &&
        !CONSTANT.test(name) &&
        !UPPER.test(name)
      ) {
        out.push(
          `${at}: a variable's name is lowerCamelCase, CONSTANT_CASE or UpperCamelCase`
        );
      }
    }
    n.forEachChild(visit);
  };
  visit(file.sourceFile);
  file.dispose();
  return out;
}

/**
 * List the TypeScript files under a folder.
 *
 * @param dir - The folder.
 * @returns The paths of its .ts files, in its subfolders too, but not in
 *   node_modules or dist.
 */
async function filesIn(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, {withFileTypes: true})) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      // device/pw/out holds the copies of the browser tests that a tool
      // generates. Git ignores this folder.
      if (
        !['node_modules', 'dist'].includes(entry.name) &&
        path !== join('device', 'pw', 'out')
      ) {
        out.push(...(await filesIn(path)));
      }
    } else if (entry.name.endsWith('.ts')) {
      out.push(path);
    }
  }
  return out;
}

/**
 * Check every TypeScript file of the client and print the problems.
 *
 * @returns The exit status: 1 if there is a problem, else 0.
 */
export async function main(): Promise<number> {
  const top = (await readdir('.')).filter(f => f.endsWith('.ts'));
  const files = [
    ...top,
    ...(await Promise.all(ROOTS.map(filesIn))).flat(),
  ].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const api = new API();
  const problems: string[] = [];
  for (const path of files) {
    problems.push(...checkSource(path, await readFile(path, 'utf8'), api));
  }
  api[Symbol.dispose]();
  for (const p of problems) console.log(p);
  console.log(`Names: ${files.length} files, ${problems.length} problems.`);
  return problems.length ? 1 : 0;
}

if (import.meta.main) process.exitCode = await main();
