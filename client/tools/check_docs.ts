// Check that each TypeScript function has a doc comment in the form that STYLE.md gives.
//
// A function needs a TSDoc comment (/** … */) with a one-line summary. It also needs a tag for each parameter
// (@param x - …), for the value it returns (@returns) and for the errors it throws (@throws).
// Boilerplate is exempt (STYLE.md, "Which functions must have a doc comment").
//
// Run it with bin/docs. It reports and exits 0; with --strict, it exits 1 if one or more functions do not agree.
import {readdir, readFile} from 'node:fs/promises';
import {join, relative} from 'node:path';
import {
  type ArrowFunction,
  type ConstructorDeclaration,
  type FunctionDeclaration,
  type FunctionExpression,
  type FunctionLikeDeclaration,
  type GetAccessorDeclaration,
  type MethodDeclaration,
  type Node,
  type SetAccessorDeclaration,
  SyntaxKind as K,
  getLeadingCommentRanges,
  isAsExpression,
  isIdentifier,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isReturnStatement,
  isSatisfiesExpression,
  isTryStatement,
  isVariableStatement,
} from 'typescript/ast';
import {API} from 'typescript/sync';

/** One thing that is missing from the doc comment of one function. */
export type Problem = {
  path: string;
  line: number;
  name: string;
  missing: string;
};

// The folders to check, from the client folder, and the files at its top level.
const ROOTS = ['src', 'test', 'e2e', 'device', 'tools'];
// A return type that tells that the function gives back no value.
const NO_VALUE = new Set([
  'void',
  'never',
  'undefined',
  'Promise<void>',
  'Promise<never>',
  'Promise<undefined>',
]);
// The kinds of nodes that are a function or that hold the function a name refers to.
const FUNCTIONS = new Set([
  K.FunctionDeclaration,
  K.MethodDeclaration,
  K.Constructor,
  K.GetAccessor,
  K.SetAccessor,
]);
const FUNCTION_VALUES = new Set([K.ArrowFunction, K.FunctionExpression]);

/**
 * Tell if a node is a function declaration, a method, a constructor or an accessor.
 *
 * @param n - The node.
 * @returns True if its kind is one of those.
 */
function isNamedFunction(
  n: Node
): n is
  | FunctionDeclaration
  | MethodDeclaration
  | ConstructorDeclaration
  | GetAccessorDeclaration
  | SetAccessorDeclaration {
  return FUNCTIONS.has(n.kind);
}

/**
 * Tell if a node is an arrow function or a function expression.
 *
 * @param n - The node.
 * @returns True if its kind is one of those.
 */
function isFunctionValue(
  n: Node | undefined
): n is ArrowFunction | FunctionExpression {
  return n !== undefined && FUNCTION_VALUES.has(n.kind);
}

/**
 * Tell if a value has a text range, as a node does.
 *
 * @param x - The value.
 * @returns True if it has numeric pos and end.
 */
function hasRange(x: unknown): x is {pos: number; end: number} {
  return (
    typeof x === 'object' &&
    x !== null &&
    'pos' in x &&
    typeof x.pos === 'number' &&
    'end' in x &&
    typeof x.end === 'number'
  );
}

/**
 * Remove brackets, `as` and `satisfies` from an expression, to find the value in it.
 *
 * @param node - The expression.
 * @returns The expression inside, or the same expression.
 */
function unwrap(node: Node | undefined): Node | undefined {
  let n = node;
  while (
    n &&
    (isParenthesizedExpression(n) ||
      isAsExpression(n) ||
      isSatisfiesExpression(n))
  )
    n = n.expression;
  return n;
}

/**
 * Walk the body of a function, but not the functions and classes in it.
 *
 * @param node - The function.
 * @param visit - Called for each node that belongs to the function itself.
 */
function ownNodes(
  node: FunctionLikeDeclaration,
  visit: (n: Node) => void
): void {
  /**
   * Visit a node, then the nodes in it, unless the node starts a new function or class.
   *
   * @param n - The node.
   */
  const step = (n: Node): void => {
    visit(n);
    if (
      FUNCTIONS.has(n.kind) ||
      FUNCTION_VALUES.has(n.kind) ||
      n.kind === K.ClassDeclaration
    )
      return;
    n.forEachChild(c => {
      step(c);
    });
  };
  node.body?.forEachChild(c => {
    step(c);
  });
}

/**
 * Find if a function gives back a value, from its return type or from its body.
 *
 * @param fn - The function.
 * @param text - The text of the file.
 * @returns True if the doc comment needs a `@returns` tag.
 */
function givesValue(fn: FunctionLikeDeclaration, text: string): boolean {
  if (fn.kind === K.Constructor || fn.kind === K.SetAccessor) return false;
  if (fn.type)
    return !NO_VALUE.has(
      text.slice(fn.type.pos, fn.type.end).replace(/\s+/g, '')
    );
  if (fn.body && fn.body.kind !== K.Block)
    return unwrap(fn.body)?.kind !== K.VoidExpression; // a concise arrow gives back its expression
  let found = false;
  ownNodes(fn, n => {
    if ((isReturnStatement(n) && n.expression) || n.kind === K.YieldExpression)
      found = true;
  });
  return found;
}

/**
 * Find if a function throws an error that goes out of the function.
 *
 * A `throw` in the `try` block of a `try` that has a `catch` does not go out,
 * because the `catch` gets it. A `throw` in the `catch` or `finally` goes out.
 *
 * @param fn - The function.
 * @returns True if the doc comment needs a `@throws` tag.
 */
function throws(fn: FunctionLikeDeclaration): boolean {
  let found = false;
  ownNodes(fn, n => {
    if (n.kind === K.ThrowStatement && !caught(n, fn)) found = true;
  });
  return found;
}

/**
 * Find if a `try` of the same function catches a `throw`.
 *
 * @param node - The `throw` statement.
 * @param fn - The function that holds it.
 * @returns True if the `throw` is in the `try` block of a `try` with a `catch`.
 */
function caught(node: Node, fn: Node): boolean {
  for (let child = node, up = node.parent; up && up !== fn;) {
    if (
      isTryStatement(up) &&
      up.catchClause !== undefined &&
      child === up.tryBlock
    )
      return true;
    child = up;
    up = up.parent;
  }
  return false;
}

/**
 * Find the doc comment directly in front of a node.
 *
 * @param text - The text of the file.
 * @param anchor - The node that the comment belongs to, such as the statement of an exported const.
 * @returns The comment, with its position; or no comment if the last comment in front is not a TSDoc comment.
 */
function docBefore(text: string, anchor: Node): {doc?: string; start: number} {
  const ranges = getLeadingCommentRanges(text, anchor.pos) ?? [];
  const last = ranges.at(-1);
  const start =
    (last?.end ?? anchor.pos) +
    (/^\s*/.exec(text.slice(last?.end ?? anchor.pos))?.[0].length ?? 0);
  const comment = last && text.slice(last.pos, last.end);
  return {doc: comment?.startsWith('/**') ? comment : undefined, start};
}

/**
 * Compare one function's doc comment with its parameters, its return value and the errors it throws.
 *
 * @param fn - The function.
 * @param anchor - The node that the doc comment belongs to.
 * @param name - The name of the function, for the report.
 * @param text - The text of the file.
 * @param path - The path of the file, for the report.
 * @returns One problem for each item that is missing. An empty list if the doc comment agrees.
 */
function checkFunction(
  fn: FunctionLikeDeclaration,
  anchor: Node,
  name: string,
  text: string,
  path: string
): Problem[] {
  const {doc, start} = docBefore(text, anchor);
  const line = text.slice(0, start).split('\n').length;
  const summary = doc
    ?.replace(/^\/\*\*|\*\/$/g, '')
    .split('\n')
    .map(l => l.replace(/^\s*\*\s?/, '').trim())
    .find(l => l);
  if (!doc || !summary || summary.startsWith('@'))
    return [{path, line, name, missing: 'doc comment'}];
  const tagged = [...doc.matchAll(/@param\s+([\w$.]+)/g)].map(m => m[1]);
  const missing: string[] = [];
  let unnamed = 0;
  for (const p of fn.parameters ?? []) {
    if (isIdentifier(p.name)) {
      if (p.name.text === 'this') continue;
      if (!tagged.includes(p.name.text)) missing.push(`@param ${p.name.text}`);
    } else unnamed++; // a destructured parameter: any tag that names no other parameter counts for it
  }
  const named = (fn.parameters ?? []).flatMap(p =>
    isIdentifier(p.name) ? [p.name.text] : []
  );
  if (unnamed > tagged.filter(t => !named.includes(t)).length)
    missing.push('@param for a destructured parameter');
  if (givesValue(fn, text) && !/@returns?\b/.test(doc))
    missing.push('@returns');
  if (throws(fn) && !/@throws\b/.test(doc)) missing.push('@throws');
  return missing.map(m => ({path, line, name, missing: m}));
}

/**
 * Find the name of a function-like node.
 *
 * @param node - The node that holds the name.
 * @param text - The text of the file.
 * @returns The name, or "(anonymous)".
 */
function nameOf(node: Node, text: string): string {
  if (node.kind === K.Constructor) return 'constructor';
  const name = 'name' in node ? node.name : undefined;
  return name && hasRange(name)
    ? text
        .slice(name.pos, name.end)
        .replace(/^(\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, '')
        .trim()
    : '(anonymous)';
}

/**
 * Check each function in one file.
 *
 * Functions that need a doc comment: function declarations, methods, constructors, accessors, and arrow functions or
 * function expressions given to a named const, to a class field, or to a member of an object that a const holds.
 * Callbacks, such as event handlers in templates and test cases, are exempt.
 *
 * @param text - The text of the file.
 * @param path - The path of the file, for the report.
 * @param api - The TypeScript API that parses the file.
 * @returns The number of functions that need a doc comment, and the problems.
 */
export function checkSource(
  text: string,
  path: string,
  api: API
): {count: number; problems: Problem[]} {
  const file = api.createSourceFile(path.replace(/^\/?/, '/'), text);
  let count = 0;
  const problems: Problem[] = [];
  const overloads = new Map<string, Node>(); // the first overload of each name, which holds the doc comment
  /**
   * Count one function and check its doc comment.
   *
   * @param fn - The function.
   * @param anchor - The node that the doc comment belongs to.
   * @param name - The name of the function, for the report.
   */
  const check = (
    fn: FunctionLikeDeclaration,
    anchor: Node,
    name: string
  ): void => {
    const key = `${fn.parent?.pos}:${name}`;
    if (!fn.body) {
      // an overload: its doc comment counts for the function with the body
      if (!overloads.has(key)) overloads.set(key, anchor);
      return;
    }
    count++;
    problems.push(
      ...checkFunction(fn, overloads.get(key) ?? anchor, name, text, path)
    );
  };
  /**
   * Find the functions in a node and in the nodes in it.
   *
   * @param node - The node.
   * @param owner - The name of the const that holds the object, if the node is a member of that object.
   */
  const visit = (node: Node, owner?: string): void => {
    if (
      isNamedFunction(node) &&
      (node.kind === K.FunctionDeclaration ||
        node.parent?.kind !== K.ObjectLiteralExpression ||
        owner)
    ) {
      check(
        node,
        node,
        owner ? `${owner}.${nameOf(node, text)}` : nameOf(node, text)
      );
    } else if (isVariableStatement(node)) {
      const decls = node.declarationList.declarations;
      for (const d of decls) {
        const value = unwrap(d.initializer);
        if (isFunctionValue(value))
          check(value, decls.length === 1 ? node : d, nameOf(d, text));
        if (value && isObjectLiteralExpression(value)) {
          value.forEachChild(m => {
            const v = isPropertyAssignment(m)
              ? unwrap(m.initializer)
              : undefined;
            if (isFunctionValue(v))
              check(v, m, `${nameOf(d, text)}.${nameOf(m, text)}`);
            visit(m, nameOf(d, text));
          });
          continue;
        }
        if (d.initializer) visit(d.initializer);
      }
      return;
    } else if (isPropertyDeclaration(node)) {
      const value = unwrap(node.initializer);
      if (isFunctionValue(value)) check(value, node, nameOf(node, text));
    }
    node.forEachChild(c => {
      visit(c);
    });
  };
  visit(file.sourceFile);
  file.dispose();
  return {count, problems};
}

/**
 * Find the TypeScript files to check.
 *
 * @param client - The client folder.
 * @returns The paths, from the client folder, in path order.
 */
async function files(client: string): Promise<string[]> {
  const found = (await readdir(client)).filter(f => f.endsWith('.ts'));
  for (const root of ROOTS) {
    const all = await readdir(join(client, root), {recursive: true}).catch(
      () => [] as string[]
    );
    found.push(
      ...all
        .filter(f => f.endsWith('.ts') && !f.endsWith('.d.ts'))
        .map(f => join(root, f))
    );
  }
  return found.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Check the client and print the report.
 *
 * @param argv - The command-line arguments.
 * @returns The exit status: 1 if --strict is given and one or more functions do not agree, otherwise 0.
 */
export async function main(argv: string[]): Promise<number> {
  const client = join(import.meta.dirname, '..');
  const api = new API();
  let total = 0;
  const problems: Problem[] = [];
  for (const f of await files(client)) {
    const found = checkSource(
      await readFile(join(client, f), 'utf8'),
      relative(join(client, '..'), join(client, f)),
      api
    );
    total += found.count;
    problems.push(...found.problems);
  }
  api[Symbol.dispose]();
  if (argv.includes('--list'))
    for (const p of problems)
      console.log(`${p.path}:${p.line} ${p.name}: ${p.missing}`);
  const undocumented = problems.filter(p => p.missing === 'doc comment').length;
  const incomplete = new Set(
    problems
      .filter(p => p.missing !== 'doc comment')
      .map(p => `${p.path}:${p.line}:${p.name}`)
  ).size;
  console.log(
    `TypeScript: ${total} functions, ${undocumented} without a doc comment, ${incomplete} with missing tags.`
  );
  return argv.includes('--strict') && problems.length ? 1 : 0;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
