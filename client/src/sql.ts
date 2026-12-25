// The changes that the SQL console makes to the text of a query (step 6,
// part 4), as Metabase makes them. This file has no side effects.
// - A query has one statement.
// - Each {{variable}} becomes a bound value.
// - An [[optional part]] stays only when its variables have values.
// - Each {{snippet: name}} becomes the SQL of the snippet.

export type SqlVar = {
  name: string;
  type: 'text' | 'number' | 'date';
  default?: string;
};
/** A problem in a query, with a message for the person who typed it. */
export class SqlProblem extends Error {}

/**
 * Find where a /* comment ends (review A.20).
 *
 * @param sql - The text.
 * @param i - The position of the /* that starts the comment.
 * @returns The position of the last character of the comment, or -1 if the
 *   comment does not end.
 */
const closeOf = (sql: string, i: number): number => {
  const at = sql.indexOf('*/', i + 2);
  return at < 0 ? -1 : at + 1;
};

/**
 * Find the parts of the text that are not strings, quoted names or comments.
 *
 * Tags and semicolons count only in these parts.
 *
 * @param sql - The text.
 * @returns The start and the end of each part.
 */
function code(sql: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let i = 0;
  let from = 0;
  while (i < sql.length) {
    const c = sql[i];
    const end =
      c === "'" || c === '"' || c === '`'
        ? sql.indexOf(c, i + 1)
        : sql.startsWith('--', i)
          ? sql.indexOf('\n', i)
          : sql.startsWith('/*', i)
            ? closeOf(sql, i)
            : -2;
    if (end === -2) {
      i++;
      continue;
    }
    out.push([from, i]);
    i = end < 0 ? sql.length : end + 1;
    if (c === "'" || c === '"' || c === '`')
      // '' inside a string
      while (sql[i] === c) i = sql.indexOf(c, i + 1) + 1 || sql.length;
    from = i;
  }
  out.push([from, sql.length]);
  return out;
}

/**
 * Split the text into pieces.
 *
 * A piece is code, or a string, a quoted name or a comment. The code does not
 * change the pieces that are not code.
 *
 * @param sql - The text.
 * @returns The pieces, in order.
 */
function pieces(sql: string): Array<{text: string; code: boolean}> {
  const out: Array<{text: string; code: boolean}> = [];
  let at = 0;
  for (const [a, b] of code(sql)) {
    if (a > at) out.push({text: sql.slice(at, a), code: false});
    if (b > a)
      // The non-breaking spaces that a browser types.
      out.push({text: sql.slice(a, b).replace(/\u00a0/g, ' '), code: true});
    at = b;
  }
  if (at < sql.length) out.push({text: sql.slice(at), code: false});
  return out;
}

const TAG = /\{\{\s*([^}]*?)\s*\}\}/g;

/**
 * List the variables that a query names, in order, each one only one time.
 *
 * After the snippets are in the query, the list includes the variables of the
 * snippets.
 *
 * @param sql - The query.
 * @returns The names of the variables.
 */
export function varsIn(sql: string): string[] {
  const names: string[] = [];
  for (const p of pieces(sql))
    if (p.code)
      for (const m of p.text.matchAll(TAG))
        if (!/^snippet:/i.test(m[1]) && !names.includes(m[1])) names.push(m[1]);
  return names;
}

/**
 * Replace each {{snippet: name}} with the SQL of that snippet.
 *
 * This also replaces snippets in snippets, to a maximum of five levels.
 *
 * @param sql - The query.
 * @param snippets - The SQL of each snippet, by name.
 * @param depth - The level now.
 * @returns The query with the snippets in it.
 * @throws SqlProblem if the snippets go more than five levels deep, or if a
 *   snippet is missing.
 */
export function withSnippets(
  sql: string,
  snippets: Map<string, string>,
  depth = 0
): string {
  if (depth > 5)
    throw new SqlProblem('Snippets inside snippets go five deep at most.');
  let used = false;
  const out = pieces(sql)
    .map(p =>
      p.code
        ? p.text.replace(TAG, (all, inner: string) => {
            const m = /^snippet:\s*(.+)$/i.exec(inner);
            if (!m) return all;
            const s = snippets.get(m[1].trim());
            if (s === undefined)
              throw new SqlProblem(
                `There is no snippet with the name "${m[1].trim()}".`
              );
            used = true;
            return s;
          })
        : p.text
    )
    .join('');
  return used ? withSnippets(out, snippets, depth + 1) : out;
}

/**
 * Get the one statement of a query, with no semicolon at the end.
 *
 * As in Metabase, the console refuses more than one statement.
 *
 * @param sql - The query.
 * @returns The statement.
 * @throws SqlProblem if there is more than one statement, or no statement.
 */
export function oneStatement(sql: string): string {
  const ps = pieces(sql);
  const semis = ps.flatMap((p, i) =>
    p.code ? [...p.text.matchAll(/;/g)].map(m => ({i, at: m.index})) : []
  );
  /**
   * Get the code after a semicolon.
   *
   * @param i - The index of the piece that has the semicolon.
   * @param at - The position of the semicolon in the piece.
   * @returns The code after it.
   */
  const rest = (i: number, at: number) =>
    ps[i].text.slice(at + 1) +
    ps
      .slice(i + 1)
      .filter(p => p.code)
      .map(p => p.text)
      .join('');
  if (semis.some(s => rest(s.i, s.at).trim() !== ''))
    throw new SqlProblem('One statement at a time: run each on its own.');
  const s = ps
    .map(p => (p.code ? p.text.replace(/;/g, '') : p.text))
    .join('')
    .trim();
  if (!pieces(s).some(p => p.code && p.text.trim()))
    throw new SqlProblem('Type a query first.');
  return s;
}

/**
 * Prepare a query to run.
 *
 * The snippets go in. Each [[optional part]] stays or goes. Each {{variable}}
 * becomes a bound value.
 *
 * @param sql - The query.
 * @param snippets - The SQL of each snippet, by name.
 * @param vars - The variables, with their types and default values.
 * @param values - The values that the person typed, by name.
 * @returns The SQL, with a ? for each value, and the values.
 * @throws SqlProblem if a snippet, a value or a bracket is not correct, or if
 *   there is not exactly one statement.
 */
export function prepare(
  sql: string,
  snippets: Map<string, string>,
  vars: SqlVar[],
  values: Record<string, string>
): {sql: string; params: Array<string | number>} {
  const full = withSnippets(sql, snippets);
  /**
   * Get the value of a variable.
   *
   * @param name - The name of the variable.
   * @returns The value, or null if it has no value.
   * @throws SqlProblem if the value does not have the type of the variable.
   */
  const value = (name: string): string | number | null => {
    const v = (
      values[name] ??
      vars.find(x => x.name === name)?.default ??
      ''
    ).trim();
    if (v === '') return null;
    const type = vars.find(x => x.name === name)?.type ?? 'text';
    if (type === 'number') {
      if (!/^-?\d+(\.\d+)?$/.test(v))
        throw new SqlProblem(`${name} needs a number.`);
      return Number(v);
    }
    if (type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v))
      throw new SqlProblem(`${name} needs a date, as 2026-01-31.`);
    return v;
  };
  // The tokens: text that does not change, [[, ]], {{tag}}, and code between
  // them.
  const toks: Array<{kind: 'text' | 'open' | 'close' | 'tag'; text: string}> =
    [];
  for (const p of pieces(full)) {
    if (!p.code) {
      toks.push({kind: 'text', text: p.text});
      continue;
    }
    for (const t of p.text.split(/(\[\[|\]\]|\{\{[^}]*?\}\})/)) {
      if (t)
        toks.push({
          kind:
            t === '[['
              ? 'open'
              : t === ']]'
                ? 'close'
                : t.startsWith('{{')
                  ? 'tag'
                  : 'text',
          text: t,
        });
    }
  }
  const params: Array<string | number> = [];
  let out = '';
  let part: typeof toks | null = null;
  /**
   * Add tokens to the output. Each tag becomes a ? and its value goes in the
   * list.
   *
   * @param ts - The tokens.
   * @throws SqlProblem if a tag has no value.
   */
  const emit = (ts: typeof toks) => {
    for (const t of ts) {
      if (t.kind !== 'tag') {
        out += t.text;
        continue;
      }
      const name = t.text.slice(2, -2).trim();
      const v = value(name);
      if (v === null)
        throw new SqlProblem(
          `Give a value for ${name}. Or, put the part that uses it in [[ ]] to make it optional.`
        );
      params.push(v);
      out += '?';
    }
  };
  for (const t of toks) {
    if (t.kind === 'open') {
      if (part) throw new SqlProblem('[[ ]] cannot go inside another.');
      part = [];
    } else if (t.kind === 'close') {
      if (!part) throw new SqlProblem('A ]] without its [[.');
      // The part stays, without its brackets, only when each variable in it has
      // a value.
      if (
        part.every(
          x => x.kind !== 'tag' || value(x.text.slice(2, -2).trim()) !== null
        )
      )
        emit(part);
      part = null;
    } else if (part) part.push(t);
    else emit([t]);
  }
  if (part) throw new SqlProblem('A [[ without its ]].');
  return {sql: oneStatement(out), params};
}
