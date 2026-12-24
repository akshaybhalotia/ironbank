// The SQL console's text work (step 6, part 4), as Metabase does it: one statement, {{variables}} bound as values,
// [[optional parts]] kept only when their variables have values, and {{snippet: name}} put in. Pure.

export type SqlVar = {
  name: string;
  type: 'text' | 'number' | 'date';
  default?: string;
};
export class SqlProblem extends Error {}

// Where a /* comment ends (its last character), or -1 if it never does (review A.20).
const closeOf = (sql: string, i: number): number => {
  const at = sql.indexOf('*/', i + 2);
  return at < 0 ? -1 : at + 1;
};

// The spans of text that aren't strings, quoted names or comments: where tags and semicolons count.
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
      while (sql[i] === c) i = sql.indexOf(c, i + 1) + 1 || sql.length; // '' inside a string
    from = i;
  }
  out.push([from, sql.length]);
  return out;
}

// Each piece of the text: either code or a string, quoted name or comment, left as it is.
function pieces(sql: string): Array<{text: string; code: boolean}> {
  const out: Array<{text: string; code: boolean}> = [];
  let at = 0;
  for (const [a, b] of code(sql)) {
    if (a > at) out.push({text: sql.slice(at, a), code: false});
    if (b > a)
      out.push({text: sql.slice(a, b).replace(/\u00a0/g, ' '), code: true}); // a browser's typed non-breaking spaces
    at = b;
  }
  if (at < sql.length) out.push({text: sql.slice(at), code: false});
  return out;
}

const TAG = /\{\{\s*([^}]*?)\s*\}\}/g;

// The variables a query names, in order, each once (snippets' own included, once put in).
export function varsIn(sql: string): string[] {
  const names: string[] = [];
  for (const p of pieces(sql))
    if (p.code)
      for (const m of p.text.matchAll(TAG))
        if (!/^snippet:/i.test(m[1]) && !names.includes(m[1])) names.push(m[1]);
  return names;
}

// {{snippet: name}} replaced by that snippet's SQL, snippets in snippets too (up to five deep).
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
                `There's no snippet called "${m[1].trim()}".`
              );
            used = true;
            return s;
          })
        : p.text
    )
    .join('');
  return used ? withSnippets(out, snippets, depth + 1) : out;
}

// One statement, with no trailing semicolon; more than one is refused, as in Metabase.
export function oneStatement(sql: string): string {
  const ps = pieces(sql);
  const semis = ps.flatMap((p, i) =>
    p.code ? [...p.text.matchAll(/;/g)].map(m => ({i, at: m.index})) : []
  );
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

// A query ready to run: snippets in, [[optional parts]] kept or dropped, each {{variable}} a bound value.
export function prepare(
  sql: string,
  snippets: Map<string, string>,
  vars: SqlVar[],
  values: Record<string, string>
): {sql: string; params: Array<string | number>} {
  const full = withSnippets(sql, snippets);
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
  // Tokens: text left as it is, [[, ]], {{tag}}, and code between them.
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
          `Fill in ${name}, or put the part that uses it in [[ ]] to make it optional.`
        );
      params.push(v);
      out += '?';
    }
  };
  for (const t of toks) {
    if (t.kind === 'open') {
      if (part) throw new SqlProblem("[[ ]] can't go inside another.");
      part = [];
    } else if (t.kind === 'close') {
      if (!part) throw new SqlProblem('A ]] without its [[.');
      // Kept, without its brackets, only when every variable in it has a value.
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
